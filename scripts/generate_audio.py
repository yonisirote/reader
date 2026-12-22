#!/usr/bin/env python3
"""Stage 2B: Kokoro ONNX American English phonics + word MP3 generator.

Run with Python 3.12 via uv (system Python is 3.14):
  /tmp/opencode/bin/uv run --python 3.12 \
      --with kokoro-onnx --with cmudict --with lameenc --with numpy \
      scripts/generate_audio.py

Notes:
- espeak-ng is NOT installed on this machine, so every Kokoro call MUST use
  is_phonemes=True (never pass raw text to Kokoro).
- All generated files match the audioPath entries in src/data/phonemes.ts and
  src/data/words.ts 1:1 (parsed directly from the TypeScript sources).
"""

from __future__ import annotations

import argparse
import re
import sys
import time
import urllib.request
from dataclasses import dataclass, field
from pathlib import Path
from typing import Iterable

import numpy as np

# ---------------------------------------------------------------------------
# Paths & constants
# ---------------------------------------------------------------------------
ROOT = Path(__file__).resolve().parent.parent
SRC_DATA = ROOT / "src" / "data"
PHONEMES_TS = SRC_DATA / "phonemes.ts"
WORDS_TS = SRC_DATA / "words.ts"
PUBLIC_DIR = ROOT / "public"
CACHE_DIR = ROOT / ".cache" / "kokoro"
AUDIT_DIR = ROOT / ".cache" / "audit"

MODEL_URL = (
    "https://github.com/thewh1teagle/kokoro-onnx/releases/latest/download/"
    "kokoro-v1.0.onnx"
)
VOICES_URL = (
    "https://github.com/thewh1teagle/kokoro-onnx/releases/latest/download/"
    "voices-v1.0.bin"
)
MODEL_PATH = CACHE_DIR / "kokoro-v1.0.onnx"
VOICES_PATH = CACHE_DIR / "voices-v1.0.bin"

VOICE = "af_heart"
SAMPLE_RATE = 24000
MP3_BITRATE = 64
MP3_QUALITY = 2

TRIM_THRESHOLD = 0.008
TRIM_MARGIN_MS = 15.0
FADE_IN_MS = 8.0
FADE_OUT_MS = 12.0

VOICED_PEAK = 0.78
VOICELESS_FRICATIVE_PEAK = 0.55

WORD_SPEED = 0.92
CARRIER_SPEED = 1.36
CARRIER_MAX_SECONDS = 0.21
CARRIER_FADE_IN_MS = 6.0
CARRIER_TAIL_FADE_MS = 65.0

AUDIT_GAP_SECONDS = 0.35

MIN_MP3_BYTES = 800
MIN_DURATION_SECONDS = 0.10
MAX_DURATION_SECONDS = 1.80
MIN_PEAK_AMPLITUDE = 0.05

# ---------------------------------------------------------------------------
# CMUdict -> Kokoro Misaki IPA
# ---------------------------------------------------------------------------
CONSONANT_MAP = {
    "B": "b",
    "CH": "ʧ",
    "D": "d",
    "DH": "ð",
    "F": "f",
    "G": "ɡ",  # IPA U+0261 (script g), NOT ASCII g
    "HH": "h",
    "JH": "ʤ",
    "K": "k",
    "L": "l",
    "M": "m",
    "N": "n",
    "NG": "ŋ",
    "P": "p",
    "R": "ɹ",
    "S": "s",
    "SH": "ʃ",
    "T": "t",
    "TH": "θ",
    "V": "v",
    "W": "w",
    "Y": "j",
    "Z": "z",
    "ZH": "ʒ",
}

# Vowel bases that do not depend on stress.
VOWEL_FIXED = {
    "AA": "ɑ",
    "AE": "æ",
    "AO": "ɔ",
    "AW": "W",
    "AY": "I",
    "EH": "ɛ",
    "EY": "A",
    "IH": "ɪ",
    "IY": "i",
    "OW": "O",
    "OY": "Y",
    "UH": "ʊ",
    "UW": "u",
}

STRESS_PREFIX = {"1": "ˈ", "2": "ˌ", "0": "", "": ""}

# Explicit American-English / canonical-phonics overrides.
# - read: primary phonics value /rēd/ (not past-tense /rĕd/)
# - bow: primary phonics value /bō/ as in ribbon bow (alt /bou/ in altPhonemes)
# - dog: checked dˈɔɡ vs dˈɑɡ; /dɔɡ/ is the standard American pronunciation
#   matching CMUdict AO1 and avoids the cot-caught merged "dag" sound.
WORD_IPA_OVERRIDES = {
    "read": "ɹˈid",
    "bow": "bˈO",
    "dog": "dˈɔɡ",
}

# ---------------------------------------------------------------------------
# Isolated phoneme synthesis recipes (signal-sliced & onset-clean)
# ---------------------------------------------------------------------------
VOWEL_IDS = {
    "a_short",
    "a_long",
    "a_broad",
    "e_short",
    "e_long",
    "i_short",
    "i_long",
    "o_short",
    "o_long",
    "u_short",
    "u_long_yu",
    "oo_long",
    "oo_short",
    "ou_ow",
    "oi_oy",
    "ar",
    "or",
    "er",
}

# Vowels sliced clean after /s/ frication (no trailing consonant or leading ə-)
S_SLICED_VOWELS: dict[str, tuple[str, float]] = {
    "a_short": ("sˈæ", 0.70),
    "a_long": ("sˈA", 0.80),
    "a_broad": ("sˈɔ", 0.78),
    "e_short": ("sˈɛ", 0.70),
    "e_long": ("sˈi", 0.80),
    "i_short": ("sˈɪ", 0.70),
    "i_long": ("sˈI", 0.80),
    "o_short": ("sˈɑ", 0.78),
    "o_long": ("sˈO", 0.80),
    "u_short": ("sˈʌ", 0.70),
    "oo_long": ("sˈu", 0.80),
    "oo_short": ("sˈʊ", 0.70),
    "ou_ow": ("sˈW", 0.80),
    "oi_oy": ("sˈY", 0.80),
    "ar": ("sˈɑɹ", 0.80),
    "or": ("sˈɔɹ", 0.80),
    "er": ("sˈɜɹ", 0.80),
}

# Unvoiced fricatives & /ks/ sliced after vowel low-frequency drop
TRAILING_FRICATIVES: dict[str, tuple[str, float, float]] = {
    "f": ("hˈɑfff", 0.78, VOICELESS_FRICATIVE_PEAK),
    "s": ("hˈɑsss", 0.78, VOICELESS_FRICATIVE_PEAK),
    "sh": ("hˈɑʃʃʃ", 0.78, VOICELESS_FRICATIVE_PEAK),
    "th_unvoiced": ("hˈɑθθθ", 0.78, VOICELESS_FRICATIVE_PEAK),
    "ks": ("hˈɑks", 0.95, 0.65),
}

# Voiced continuants sliced clean after the carrier vowel so there is no
# trailing "uh" schwa (e.g. "mmmm" instead of "muh").
SUSTAINED_VOICED_CONSONANTS: dict[str, tuple[str, float, float, float]] = {
    "m": ("hˈɪmmm", 0.72, 0.58, 0.72),
    "n": ("hˈɪnnn", 0.72, 0.56, 0.72),
    "l": ("hˈɪlll", 0.72, 0.56, 0.72),
    "r": ("hˈɪɹɹɹ", 0.72, 0.58, 0.72),
    "v": ("hˈɑvvv", 0.72, 0.52, 0.70),
    "z": ("hˈɑzzz", 0.72, 0.54, 0.68),
    "th_voiced": ("hˈɑððð", 0.72, 0.55, 0.70),
    "ng": ("hˈɪŋŋŋ", 0.72, 0.58, 0.72),
}

# Stops, affricates & glides: stress ˈ AFTER consonant before ʌ eliminates
# Kokoro's phantom leading "ə-" / "əl-" onset.
CARRIER_CONSONANTS: dict[str, str] = {
    "b": "bˈʌ",
    "k": "kˈʌ",
    "d": "dˈʌ",
    "g": "ɡˈʌ",  # IPA U+0261
    "h": "hˈʌ",
    "j": "ʤˈʌ",
    "p": "pˈʌ",
    "kw": "kwˈʌ",
    "t": "tˈʌ",
    "w": "wˈʌ",
    "y_cons": "jˈʌ",
    "ch": "ʧˈʌ",
}

DIGRAPH_IDS = {"sh", "ch", "th_unvoiced", "th_voiced", "ng", "kw", "ks"}
SINGLE_LETTER_CONSONANT_IDS = {
    "b",
    "k",
    "d",
    "f",
    "g",
    "h",
    "j",
    "l",
    "m",
    "n",
    "p",
    "r",
    "s",
    "t",
    "v",
    "w",
    "y_cons",
    "z",
}
SAMPLE_WORDS_FOR_AUDIT = ["dog", "cat", "ship", "leaf", "cake"]


# ---------------------------------------------------------------------------
# Data parsing (TypeScript -> Python)
# ---------------------------------------------------------------------------
@dataclass
class PhonemeEntry:
    id: str
    ipa: str
    kokoro_ipa: str
    label: str
    example_word: str
    is_continuous: bool
    is_silent: bool
    audio_path: str


@dataclass
class WordEntry:
    word: str
    audio_path: str


@dataclass
class RenderedClip:
    key: str
    audio: np.ndarray
    duration: float
    peak: float
    rms: float
    token: str
    audio_path: str
    speed: float
    output_file: Path
    mp3_bytes: int = 0
    meta: dict = field(default_factory=dict)


def _ts_string_field(block: str, name: str, default: str | None = None) -> str | None:
    match = re.search(rf"\b{name}:\s*'([^']*)'", block)
    if match:
        return match.group(1)
    return default


def parse_phonemes_ts(path: Path) -> list[PhonemeEntry]:
    text = path.read_text(encoding="utf-8")
    entries: list[PhonemeEntry] = []
    for match in re.finditer(r"\bphoneme\(\{(.*?)\}\)", text, re.S):
        block = match.group(1)
        phoneme_id = _ts_string_field(block, "id")
        if not phoneme_id:
            continue
        audio_path = _ts_string_field(
            block, "audioPath", f"/audio/phonemes/{phoneme_id}.mp3"
        )
        assert audio_path is not None
        cont_match = re.search(r"\bisContinuous:\s*(true|false)", block)
        is_continuous = bool(cont_match and cont_match.group(1) == "true")
        is_silent = bool(re.search(r"\bisSilent:\s*true", block))
        entries.append(
            PhonemeEntry(
                id=phoneme_id,
                ipa=_ts_string_field(block, "ipa", "") or "",
                kokoro_ipa=_ts_string_field(block, "kokoroIpa", "") or "",
                label=_ts_string_field(block, "label", phoneme_id) or phoneme_id,
                example_word=_ts_string_field(block, "exampleWord", "") or "",
                is_continuous=is_continuous,
                is_silent=is_silent,
                audio_path=audio_path,
            )
        )
    if not entries:
        raise ValueError(f"No phoneme entries parsed from {path}")
    ids = [e.id for e in entries]
    if len(ids) != len(set(ids)):
        raise ValueError("Duplicate phoneme ids in phonemes.ts")
    return entries


def parse_words_ts(path: Path) -> list[WordEntry]:
    text = path.read_text(encoding="utf-8")
    entries: list[WordEntry] = []
    for match in re.finditer(r"\bword\(\{(.*?)\}\)", text, re.S):
        block = match.group(1)
        word = _ts_string_field(block, "word")
        if not word:
            continue
        audio_path = _ts_string_field(block, "audioPath", f"/audio/words/{word}.mp3")
        assert audio_path is not None
        entries.append(WordEntry(word=word, audio_path=audio_path))
    if not entries:
        raise ValueError(f"No word entries parsed from {path}")
    words = [e.word for e in entries]
    if len(words) != len(set(words)):
        raise ValueError("Duplicate word entries in words.ts")
    return entries


# ---------------------------------------------------------------------------
# CMUdict conversion
# ---------------------------------------------------------------------------
def cmu_phones_to_kokoro_ipa(phones: Iterable[str]) -> str:
    out: list[str] = []
    for raw in phones:
        m = re.fullmatch(r"([A-Z]+)([012])?", raw)
        if not m:
            raise ValueError(f"Unrecognized CMUdict phone: {raw!r}")
        base, stress = m.group(1), m.group(2) or ""
        if base in VOWEL_FIXED:
            out.append(STRESS_PREFIX[stress] + VOWEL_FIXED[base])
        elif base == "AH":
            vowel = "ə" if stress == "0" or stress == "" else "ʌ"
            out.append(STRESS_PREFIX[stress] + vowel)
        elif base == "ER":
            vowel = "ɚ" if stress == "0" or stress == "" else "ɜɹ"
            out.append(STRESS_PREFIX[stress] + vowel)
        elif base in CONSONANT_MAP:
            out.append(CONSONANT_MAP[base])
        else:
            raise ValueError(f"Unmapped CMUdict phone: {raw!r}")
    return "".join(out)


def build_word_ipa_map(words: list[WordEntry]) -> dict[str, str]:
    import cmudict

    cmu = cmudict.dict()
    result: dict[str, str] = {}
    missing: list[str] = []
    for entry in words:
        word = entry.word
        if word in WORD_IPA_OVERRIDES:
            result[word] = WORD_IPA_OVERRIDES[word]
            continue
        pronunciations = cmu.get(word.lower())
        if not pronunciations:
            missing.append(word)
            continue
        result[word] = cmu_phones_to_kokoro_ipa(pronunciations[0])
    if missing:
        raise ValueError(
            "Words missing from CMUdict (add explicit WORD_IPA_OVERRIDES): "
            + ", ".join(missing)
        )
    return result


# ---------------------------------------------------------------------------
# Model download / Kokoro setup
# ---------------------------------------------------------------------------
def ensure_file(path: Path, url: str) -> None:
    if path.exists() and path.stat().st_size > 10_000:
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".part")
    print(f"Downloading {url}\n  -> {path}")
    req = urllib.request.Request(url, headers={"User-Agent": "reader-audio-gen/1.0"})
    with urllib.request.urlopen(req) as resp, tmp.open("wb") as fh:
        while True:
            chunk = resp.read(1024 * 1024)
            if not chunk:
                break
            fh.write(chunk)
    tmp.replace(path)


def load_kokoro():
    ensure_file(MODEL_PATH, MODEL_URL)
    ensure_file(VOICES_PATH, VOICES_URL)
    from kokoro_onnx import Kokoro

    print(f"Loading Kokoro model from {MODEL_PATH} ...")
    return Kokoro(str(MODEL_PATH), str(VOICES_PATH))


# ---------------------------------------------------------------------------
# Audio post-processing & MP3 encoding
# ---------------------------------------------------------------------------
def trim_silence(
    audio: np.ndarray,
    sr: int = SAMPLE_RATE,
    threshold: float = TRIM_THRESHOLD,
    margin_ms: float = TRIM_MARGIN_MS,
) -> np.ndarray:
    audio = np.asarray(audio, dtype=np.float32).reshape(-1)
    audio = np.nan_to_num(audio, nan=0.0, posinf=0.0, neginf=0.0)
    above = np.flatnonzero(np.abs(audio) > threshold)
    if above.size == 0:
        return audio.copy()
    margin = int(round(sr * margin_ms / 1000.0))
    start = max(0, int(above[0]) - margin)
    end = min(len(audio), int(above[-1]) + 1 + margin)
    return audio[start:end].copy()


def apply_cosine_fades(
    audio: np.ndarray,
    sr: int = SAMPLE_RATE,
    fade_in_ms: float = FADE_IN_MS,
    fade_out_ms: float = FADE_OUT_MS,
) -> np.ndarray:
    y = np.asarray(audio, dtype=np.float32).copy()
    n_in = min(len(y), int(round(sr * fade_in_ms / 1000.0)))
    if n_in > 1:
        ramp_in = 0.5 - 0.5 * np.cos(
            np.linspace(0.0, np.pi, n_in, dtype=np.float32)
        )
        y[:n_in] *= ramp_in
    n_out = min(len(y), int(round(sr * fade_out_ms / 1000.0)))
    if n_out > 1:
        ramp_out = 0.5 + 0.5 * np.cos(
            np.linspace(0.0, np.pi, n_out, dtype=np.float32)
        )
        y[-n_out:] *= ramp_out
    return y


def normalize_peak(audio: np.ndarray, target_peak: float) -> np.ndarray:
    peak = float(np.max(np.abs(audio))) if audio.size else 0.0
    if peak < 1e-9:
        raise ValueError("Cannot normalize silent audio clip")
    return (audio * (target_peak / peak)).astype(np.float32)


def encode_mp3(audio: np.ndarray, sr: int = SAMPLE_RATE) -> bytes:
    import lameenc

    pcm = np.clip(np.asarray(audio, dtype=np.float32).reshape(-1), -1.0, 1.0)
    pcm16 = np.rint(pcm * 32767.0).astype(np.int16)
    encoder = lameenc.Encoder()
    encoder.set_bit_rate(MP3_BITRATE)
    encoder.set_in_sample_rate(sr)
    encoder.set_out_sample_rate(sr)
    encoder.set_channels(1)
    encoder.set_quality(MP3_QUALITY)
    mp3 = encoder.encode(pcm16.tobytes())
    mp3 += encoder.flush()
    return bytes(mp3)


def measure(audio: np.ndarray, sr: int = SAMPLE_RATE) -> tuple[float, float, float]:
    duration = len(audio) / float(sr)
    peak = float(np.max(np.abs(audio))) if audio.size else 0.0
    rms = float(np.sqrt(np.mean(np.square(audio, dtype=np.float64)))) if audio.size else 0.0
    return duration, peak, rms


# ---------------------------------------------------------------------------
# Signal feature slicing & synthesis
# ---------------------------------------------------------------------------
def frame_features(
    audio: np.ndarray,
    sr: int = SAMPLE_RATE,
    win: int = 240,
    hop: int = 48,
) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray, int]:
    audio = np.asarray(audio, dtype=np.float32).reshape(-1)
    n = max(1, (len(audio) - win) // hop + 1)
    low_e = np.zeros(n, dtype=np.float64)
    high_e = np.zeros(n, dtype=np.float64)
    rms = np.zeros(n, dtype=np.float64)
    zcr = np.zeros(n, dtype=np.float64)
    freqs = np.fft.rfftfreq(win, 1.0 / sr)
    low_mask = (freqs >= 80.0) & (freqs <= 1400.0)
    high_mask = freqs >= 3000.0
    hann = np.hanning(win)
    for i in range(n):
        seg = audio[i * hop : i * hop + win]
        if len(seg) < win:
            seg = np.pad(seg, (0, win - len(seg)))
        rms[i] = np.sqrt(np.mean(seg ** 2) + 1e-12)
        zcr[i] = np.mean((seg[:-1] * seg[1:]) < 0)
        spec = np.abs(np.fft.rfft(seg * hann)) ** 2
        low_e[i] = np.sum(spec[low_mask])
        high_e[i] = np.sum(spec[high_mask])
    return rms, low_e, high_e, zcr, hop


def slice_vowel_after_s(
    audio: np.ndarray,
    sr: int = SAMPLE_RATE,
    extra_start_ms: float = 26.0,
) -> np.ndarray:
    rms, low_e, high_e, zcr, hop = frame_features(audio, sr=sr)
    first_half = max(1, int(len(rms) * 0.65))
    max_high = float(np.max(high_e[:first_half])) + 1e-12
    s_frames = np.where(
        (high_e[:first_half] > max_high * 0.08) & (zcr[:first_half] > 0.22)
    )[0]
    after_s = int(s_frames[-1]) + 1 if len(s_frames) > 0 else 0

    max_low = float(np.max(low_e[after_s:])) + 1e-12
    voiced = np.where(
        (low_e[after_s:] > max_low * 0.15) & (zcr[after_s:] < 0.18)
    )[0]
    if len(voiced) == 0:
        voiced = np.where(low_e[after_s:] > max_low * 0.08)[0]
    if len(voiced) == 0:
        return apply_cosine_fades(trim_silence(audio, sr), sr, 16.0, 28.0)

    v_start_frame = after_s + int(voiced[0])
    v_end_frame = after_s + int(voiced[-1]) + int(round((sr * 0.035) / hop))
    start = min(
        len(audio) - 1, int(round(v_start_frame * hop + sr * extra_start_ms / 1000.0))
    )
    end = min(len(audio), int(v_end_frame * hop))
    if end - start < int(sr * 0.14):
        start = max(0, int(v_start_frame * hop))
        end = min(len(audio), start + int(sr * 0.28))
    return apply_cosine_fades(audio[start:end], sr, 16.0, 28.0)


def slice_trailing_fricative(audio: np.ndarray, sr: int = SAMPLE_RATE) -> np.ndarray:
    _, low_e, _, _, hop = frame_features(audio, sr=sr)
    max_low = float(np.max(low_e)) + 1e-12
    peak_low_idx = int(np.argmax(low_e))
    after = np.where(low_e[peak_low_idx:] < max_low * 0.025)[0]
    if len(after) == 0:
        return apply_cosine_fades(trim_silence(audio, sr, 0.005), sr, 12.0, 25.0)
    start = int(round((peak_low_idx + int(after[0])) * hop + sr * 0.015))
    tail = trim_silence(audio[start:], sr, threshold=0.005, margin_ms=7.5)
    return apply_cosine_fades(tail, sr, 12.0, 25.0)


def synthesize_phoneme(kokoro, entry: PhonemeEntry) -> tuple[np.ndarray, str, float]:
    if entry.id == "u_long_yu":
        token = "jˈu"
        speed = 0.85
        audio, sr = kokoro.create(token, voice=VOICE, speed=speed, is_phonemes=True)
        audio = trim_silence(audio, sr)
        audio = apply_cosine_fades(audio, sr, 10.0, 22.0)
        audio = normalize_peak(audio, VOICED_PEAK)
        return audio, token, speed

    if entry.id in S_SLICED_VOWELS:
        token, speed = S_SLICED_VOWELS[entry.id]
        audio, sr = kokoro.create(token, voice=VOICE, speed=speed, is_phonemes=True)
        audio = slice_vowel_after_s(audio, sr, extra_start_ms=26.0)
        audio = normalize_peak(audio, VOICED_PEAK)
        return audio, token, speed

    if entry.id in TRAILING_FRICATIVES:
        token, speed, target_peak = TRAILING_FRICATIVES[entry.id]
        audio, sr = kokoro.create(token, voice=VOICE, speed=speed, is_phonemes=True)
        audio = slice_trailing_fricative(audio, sr)
        audio = normalize_peak(audio, target_peak)
        return audio, token, speed

    if entry.id in SUSTAINED_VOICED_CONSONANTS:
        token, speed, cut_frac, target_peak = SUSTAINED_VOICED_CONSONANTS[entry.id]
        audio, sr = kokoro.create(token, voice=VOICE, speed=speed, is_phonemes=True)
        trimmed = trim_silence(audio, sr, threshold=0.01, margin_ms=5.0)
        cut = int(len(trimmed) * cut_frac)
        audio = apply_cosine_fades(trimmed[cut:], sr, 20.0, 28.0)
        audio = normalize_peak(audio, target_peak)
        return audio, token, speed

    if entry.id in CARRIER_CONSONANTS:
        token = CARRIER_CONSONANTS[entry.id]
        audio, sr = kokoro.create(
            token, voice=VOICE, speed=CARRIER_SPEED, is_phonemes=True
        )
        audio = trim_silence(audio, sr, threshold=0.008, margin_ms=5.0)
        max_samples = int(round(sr * CARRIER_MAX_SECONDS))
        if len(audio) > max_samples:
            audio = audio[:max_samples].copy()
        audio = apply_cosine_fades(audio, sr, CARRIER_FADE_IN_MS, CARRIER_TAIL_FADE_MS)
        audio = normalize_peak(audio, VOICED_PEAK)
        return audio, token, CARRIER_SPEED

    raise ValueError(f"No synthesis recipe for phoneme id {entry.id!r}")


def synthesize_word(
    kokoro, entry: WordEntry, ipa: str
) -> tuple[np.ndarray, str, float]:
    audio, sr = kokoro.create(
        ipa, voice=VOICE, speed=WORD_SPEED, is_phonemes=True
    )
    audio = trim_silence(audio, sr)
    audio = apply_cosine_fades(audio, sr, FADE_IN_MS, FADE_OUT_MS)
    audio = normalize_peak(audio, VOICED_PEAK)
    return audio, ipa, WORD_SPEED


def public_target(audio_path: str) -> Path:
    return PUBLIC_DIR / audio_path.lstrip("/")


# ---------------------------------------------------------------------------
# Audit clips
# ---------------------------------------------------------------------------
def build_audit_clips(
    phoneme_clips: dict[str, RenderedClip],
    word_clips: dict[str, RenderedClip],
    phoneme_entries: list[PhonemeEntry],
) -> None:
    AUDIT_DIR.mkdir(parents=True, exist_ok=True)
    ordered_ids = [p.id for p in phoneme_entries if not p.is_silent]
    vowel_ids = [pid for pid in ordered_ids if pid in VOWEL_IDS]
    consonants_ids = [pid for pid in ordered_ids if pid not in VOWEL_IDS]
    digraph_ids = [pid for pid in ordered_ids if pid in DIGRAPH_IDS]

    audit_sets: list[tuple[str, list[RenderedClip]]] = [
        ("vowels.mp3", [phoneme_clips[pid] for pid in vowel_ids]),
        (
            "consonants.mp3",
            [
                phoneme_clips[pid]
                for pid in consonants_ids
                if pid not in DIGRAPH_IDS
            ],
        ),
        (
            "digraphs_and_sample_words.mp3",
            [phoneme_clips[pid] for pid in digraph_ids]
            + [word_clips[word] for word in SAMPLE_WORDS_FOR_AUDIT],
        ),
    ]

    gap = np.zeros(int(round(SAMPLE_RATE * AUDIT_GAP_SECONDS)), dtype=np.float32)
    print("\n" + "=" * 78)
    print("AUDIT CLIPS (.cache/audit/)")
    print("=" * 78)
    for filename, clips in audit_sets:
        parts: list[np.ndarray] = []
        for idx, clip in enumerate(clips):
            parts.append(clip.audio)
            if idx != len(clips) - 1:
                parts.append(gap)
        clip_audio = np.concatenate(parts)
        mp3 = encode_mp3(clip_audio, SAMPLE_RATE)
        out_path = AUDIT_DIR / filename
        out_path.write_bytes(mp3)
        total_dur, total_peak, total_rms = measure(clip_audio, SAMPLE_RATE)
        print(
            f"\n[{filename}] items={len(clips)} duration={total_dur:.3f}s "
            f"peak={total_peak:.3f} rms={total_rms:.3f} bytes={len(mp3)}"
        )
        print(f"  {'#':>2}  {'item':<20} {'token/ipa':<18} {'dur(s)':>7} "
              f"{'peak':>6} {'rms':>6}")
        for idx, clip in enumerate(clips, start=1):
            print(
                f"  {idx:>2}  {clip.key:<20} {clip.token:<18} "
                f"{clip.duration:>7.3f} {clip.peak:>6.3f} {clip.rms:>6.3f}"
            )
        print(f"  order: {', '.join(c.key for c in clips)}")


# ---------------------------------------------------------------------------
# Validation
# ---------------------------------------------------------------------------
def validate_outputs(
    phoneme_entries: list[PhonemeEntry],
    word_entries: list[WordEntry],
    phoneme_clips: dict[str, RenderedClip],
    word_clips: dict[str, RenderedClip],
) -> None:
    non_silent_phonemes = [p for p in phoneme_entries if not p.is_silent]

    # 1. 1:1 coverage of all declared audioPath entries.
    for entry in non_silent_phonemes:
        target = public_target(entry.audio_path)
        assert target.exists(), f"Missing phoneme audio: {target}"
        assert entry.id in phoneme_clips, f"Phoneme not synthesized: {entry.id}"
        assert phoneme_clips[entry.id].audio_path == entry.audio_path
    for entry in word_entries:
        target = public_target(entry.audio_path)
        assert target.exists(), f"Missing word audio: {target}"
        actual_bytes = target.stat().st_size
        assert actual_bytes > MIN_MP3_BYTES, (
            f"{target.name} too small: {actual_bytes} bytes"
        )
        if entry.word in word_clips:
            assert word_clips[entry.word].audio_path == entry.audio_path

    # 2. Every generated MP3 passes size, raw duration, and peak checks.
    all_clips = list(phoneme_clips.values()) + list(word_clips.values())
    for clip in all_clips:
        actual_bytes = clip.output_file.stat().st_size
        assert actual_bytes == clip.mp3_bytes
        assert actual_bytes > MIN_MP3_BYTES, (
            f"{clip.output_file.name} too small: {actual_bytes} bytes"
        )
        assert MIN_DURATION_SECONDS <= clip.duration <= MAX_DURATION_SECONDS, (
            f"{clip.key} duration out of bounds: {clip.duration:.3f}s "
            f"(token={clip.token!r})"
        )
        assert clip.peak > MIN_PEAK_AMPLITUDE, (
            f"{clip.key} peak too low: {clip.peak:.3f}"
        )

    # 3. Exact file parity in both output directories.
    expected_phoneme_files = {
        public_target(p.audio_path).name for p in non_silent_phonemes
    }
    actual_phoneme_files = {
        f.name for f in (PUBLIC_DIR / "audio" / "phonemes").glob("*.mp3")
    }
    assert actual_phoneme_files == expected_phoneme_files, (
        "Phoneme file drift: "
        f"missing={sorted(expected_phoneme_files - actual_phoneme_files)} "
        f"extra={sorted(actual_phoneme_files - expected_phoneme_files)}"
    )

    expected_word_files = {public_target(w.audio_path).name for w in word_entries}
    actual_word_files = {
        f.name for f in (PUBLIC_DIR / "audio" / "words").glob("*.mp3")
    }
    assert actual_word_files == expected_word_files, (
        "Word file drift: "
        f"missing={sorted(expected_word_files - actual_word_files)} "
        f"extra={sorted(actual_word_files - expected_word_files)}"
    )

    print(
        f"\nValidation passed: {len(non_silent_phonemes)} phoneme MP3s + "
        f"{len(word_entries)} word MP3s, 100% audioPath parity, all files "
        f">{MIN_MP3_BYTES} bytes with valid duration/peak."
    )


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------
def main() -> int:
    parser = argparse.ArgumentParser(description="Generate SoundSlide phonics & word MP3s")
    parser.add_argument(
        "--skip-existing-words",
        action="store_true",
        help="Keep existing valid word MP3s (still synthesizes audit sample words)",
    )
    args = parser.parse_args()
    t_start = time.time()

    phoneme_entries = parse_phonemes_ts(PHONEMES_TS)
    word_entries = parse_words_ts(WORDS_TS)
    non_silent_phonemes = [p for p in phoneme_entries if not p.is_silent]

    print(
        f"Parsed {len(phoneme_entries)} phoneme definitions "
        f"({len(non_silent_phonemes)} non-silent) from {PHONEMES_TS.name}"
    )
    print(f"Parsed {len(word_entries)} words from {WORDS_TS.name}")

    # Verify every non-silent phoneme has exactly one synthesis recipe.
    non_silent_ids = {p.id for p in non_silent_phonemes}
    recipe_ids = (
        {"u_long_yu"}
        | set(S_SLICED_VOWELS)
        | set(TRAILING_FRICATIVES)
        | set(SUSTAINED_VOICED_CONSONANTS)
        | set(CARRIER_CONSONANTS)
    )
    assert recipe_ids == non_silent_ids, (
        "Phoneme recipe mismatch: "
        f"missing_recipes={sorted(non_silent_ids - recipe_ids)} "
        f"unknown_recipes={sorted(recipe_ids - non_silent_ids)}"
    )

    word_ipa = build_word_ipa_map(word_entries)
    print("\nWord IPA mapping (overrides: "
          + ", ".join(f"{k}={v}" for k, v in WORD_IPA_OVERRIDES.items())
          + ")")

    kokoro = load_kokoro()

    (PUBLIC_DIR / "audio" / "phonemes").mkdir(parents=True, exist_ok=True)
    (PUBLIC_DIR / "audio" / "words").mkdir(parents=True, exist_ok=True)
    AUDIT_DIR.mkdir(parents=True, exist_ok=True)

    # ---- Isolated phonemes ------------------------------------------------
    print("\n" + "=" * 78)
    print("SYNTHESIZING PHONEMES")
    print("=" * 78)
    print(f"{'id':<14} {'token':<10} {'spd':>4} {'dur(s)':>7} {'peak':>6} "
          f"{'rms':>6} {'bytes':>6}")
    phoneme_clips: dict[str, RenderedClip] = {}
    for entry in non_silent_phonemes:
        audio, token, speed = synthesize_phoneme(kokoro, entry)
        duration, peak, rms = measure(audio, SAMPLE_RATE)
        mp3 = encode_mp3(audio, SAMPLE_RATE)
        out_path = public_target(entry.audio_path)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_bytes(mp3)
        clip = RenderedClip(
            key=entry.id,
            audio=audio,
            duration=duration,
            peak=peak,
            rms=rms,
            token=token,
            audio_path=entry.audio_path,
            speed=speed,
            output_file=out_path,
            mp3_bytes=len(mp3),
            meta={"label": entry.label, "ipa": entry.ipa},
        )
        phoneme_clips[entry.id] = clip
        print(
            f"{entry.id:<14} {token:<10} {speed:>4.2f} {duration:>7.3f} "
            f"{peak:>6.3f} {rms:>6.3f} {len(mp3):>6}"
        )

    # ---- Whole words ------------------------------------------------------
    print("\n" + "=" * 78)
    print("SYNTHESIZING WORDS")
    print("=" * 78)
    print(f"{'word':<12} {'ipa':<20} {'dur(s)':>7} {'peak':>6} {'rms':>6} "
          f"{'bytes':>6}")
    word_clips: dict[str, RenderedClip] = {}
    audit_word_set = set(SAMPLE_WORDS_FOR_AUDIT)
    for entry in word_entries:
        out_path = public_target(entry.audio_path)
        if (
            args.skip_existing_words
            and entry.word not in audit_word_set
            and out_path.exists()
            and out_path.stat().st_size > MIN_MP3_BYTES
        ):
            continue
        ipa = word_ipa[entry.word]
        audio, token, speed = synthesize_word(kokoro, entry, ipa)
        duration, peak, rms = measure(audio, SAMPLE_RATE)
        mp3 = encode_mp3(audio, SAMPLE_RATE)
        out_path = public_target(entry.audio_path)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_bytes(mp3)
        clip = RenderedClip(
            key=entry.word,
            audio=audio,
            duration=duration,
            peak=peak,
            rms=rms,
            token=token,
            audio_path=entry.audio_path,
            speed=speed,
            output_file=out_path,
            mp3_bytes=len(mp3),
            meta={"ipa": ipa},
        )
        word_clips[entry.word] = clip
        print(
            f"{entry.word:<12} {ipa:<20} {duration:>7.3f} {peak:>6.3f} "
            f"{rms:>6.3f} {len(mp3):>6}"
        )

    # ---- Audit clips ------------------------------------------------------
    build_audit_clips(phoneme_clips, word_clips, phoneme_entries)

    # ---- Validation -------------------------------------------------------
    validate_outputs(
        phoneme_entries, word_entries, phoneme_clips, word_clips
    )

    print(f"\nDone in {time.time() - t_start:.1f}s")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except AssertionError as exc:
        print(f"VALIDATION FAILED: {exc}", file=sys.stderr)
        raise
