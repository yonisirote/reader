#!/usr/bin/env python3
"""Generate exact phoneme-level timestamps for all word MP3s in src/data/words.ts.

Uses Meta's torchaudio MMS_FA neural CTC forced aligner directly on the decoded
public/audio/words/*.mp3 waveforms, followed by acoustic energy/spectral
boundary refinement between adjacent CTC anchors.

Run with uv:
  uv run --python 3.12 \
      --extra-index-url https://download.pytorch.org/whl/cpu \
      --index-strategy unsafe-best-match \
      --with torch --with torchaudio --with miniaudio --with numpy \
      scripts/align_words.py
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from pathlib import Path

import miniaudio
import numpy as np
import torch
import torchaudio

ROOT = Path(__file__).resolve().parent.parent
WORDS_TS = ROOT / "src" / "data" / "words.ts"
PHONEMES_TS = ROOT / "src" / "data" / "phonemes.ts"
PUBLIC_DIR = ROOT / "public"
OUT_TS = ROOT / "src" / "data" / "wordAlignments.ts"

VOWEL_IDS = {
    "a_short", "a_long", "a_broad",
    "e_short", "e_long",
    "i_short", "i_long",
    "o_short", "o_long",
    "u_short", "u_long_yu",
    "oo_long", "oo_short",
    "ou_ow", "oi_oy",
    "ar", "or", "er",
}
FRICATIVE_IDS = {"s", "sh", "f", "th_unvoiced", "th_voiced", "v", "z", "h"}
STOP_IDS = {"b", "d", "g", "k", "p", "t", "ch", "j", "kw", "ks"}


@dataclass
class WordSpec:
    word: str
    audio_path: str
    hint_tiles: list[str]
    canonical_phonemes: list[str]
    grapheme_groups: list[str]


def parse_words(path: Path) -> list[WordSpec]:
    text = path.read_text(encoding="utf-8")
    specs: list[WordSpec] = []
    for match in re.finditer(r"\bword\(\{(.*?)\}\)", text, re.S):
        block = match.group(1)
        word_m = re.search(r"\bword:\s*'([^']+)'", block)
        ht_m = re.search(r"\bhintTiles:\s*\[([^\]]+)\]", block)
        cp_m = re.search(r"\bcanonicalPhonemes:\s*\[([^\]]+)\]", block)
        if not (word_m and ht_m and cp_m):
            continue
        w = word_m.group(1)
        ap_m = re.search(r"\baudioPath:\s*'([^']+)'", block)
        audio_path = ap_m.group(1) if ap_m else f"/audio/words/{w}.mp3"
        hint_tiles = re.findall(r"'([^']+)'", ht_m.group(1))
        canonical = re.findall(r"'([^']+)'", cp_m.group(1))

        # Collapse double letters (matching computeSoundGroups) to form grapheme groups.
        collapsed: list[str] = []
        i = 0
        while i < len(hint_tiles):
            t = hint_tiles[i]
            if (
                i + 1 < len(hint_tiles)
                and len(t) == 1
                and hint_tiles[i + 1] == t
            ):
                collapsed.append(t + t)
                i += 2
            else:
                collapsed.append(t)
                i += 1

        # Drop trailing silent 'e' when grapheme groups have 1 extra trailing 'e'.
        if len(collapsed) == len(canonical) + 1 and collapsed[-1] == "e":
            spoken_groups = collapsed[:-1]
        else:
            spoken_groups = collapsed

        if len(spoken_groups) != len(canonical):
            raise ValueError(
                f"Grapheme/phoneme mismatch for {w!r}: "
                f"groups={spoken_groups} vs canonical={canonical}"
            )
        if "".join(hint_tiles) != w:
            raise ValueError(f"hintTiles {hint_tiles} != {w!r}")

        specs.append(
            WordSpec(
                word=w,
                audio_path=audio_path,
                hint_tiles=hint_tiles,
                canonical_phonemes=canonical,
                grapheme_groups=spoken_groups,
            )
        )
    return specs


def compute_frame_features(
    audio: np.ndarray,
    sr: int,
    win_ms: float = 16.0,
    hop_ms: float = 4.0,
) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """Compute time-indexed RMS, low-band (voiced) energy, high-band (fricative) energy, and ZCR."""
    win = max(64, int(round(sr * win_ms / 1000.0)))
    hop = max(16, int(round(sr * hop_ms / 1000.0)))
    n = max(1, (len(audio) - win) // hop + 1)
    times = (np.arange(n) * hop + win / 2.0) / float(sr)
    rms = np.zeros(n, dtype=np.float64)
    low_e = np.zeros(n, dtype=np.float64)
    high_e = np.zeros(n, dtype=np.float64)
    zcr = np.zeros(n, dtype=np.float64)

    freqs = np.fft.rfftfreq(win, 1.0 / sr)
    low_mask = (freqs >= 80.0) & (freqs <= 1600.0)
    high_mask = freqs >= 2800.0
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

    return times, rms, low_e, high_e, zcr


def find_speech_bounds(
    times: np.ndarray,
    rms: np.ndarray,
    duration: float,
) -> tuple[float, float]:
    peak = float(np.max(rms)) if len(rms) else 0.0
    if peak < 1e-5:
        return 0.0, duration
    onset_thresh = max(0.012, peak * 0.06)
    offset_thresh = max(0.008, peak * 0.035)
    above_on = np.flatnonzero(rms >= onset_thresh)
    above_off = np.flatnonzero(rms >= offset_thresh)
    if len(above_on) == 0 or len(above_off) == 0:
        return 0.0, duration
    start = max(0.0, float(times[above_on[0]]) - 0.012)
    end = min(duration, float(times[above_off[-1]]) + 0.022)
    return start, max(start + 0.08, end)


def refine_boundary(
    left_ph: str,
    right_ph: str,
    left_anchor: float,
    right_anchor: float,
    times: np.ndarray,
    rms: np.ndarray,
    low_e: np.ndarray,
    high_e: np.ndarray,
    zcr: np.ndarray,
) -> float:
    """Refine the acoustic boundary between two adjacent phonemes given CTC anchor centers."""
    mid = 0.5 * (left_anchor + right_anchor)
    if right_anchor - left_anchor < 0.028:
        return mid

    # Restrict search strictly inside the interval between anchors (with safety margins).
    margin = min(0.012, (right_anchor - left_anchor) * 0.18)
    lo_t = left_anchor + margin
    hi_t = right_anchor - margin
    mask = (times >= lo_t) & (times <= hi_t)
    idxs = np.flatnonzero(mask)
    if len(idxs) < 2:
        return mid

    seg_rms = rms[idxs]
    seg_low = low_e[idxs]
    seg_high = high_e[idxs]
    seg_times = times[idxs]

    left_is_vowel = left_ph in VOWEL_IDS
    right_is_vowel = right_ph in VOWEL_IDS
    left_is_stop = left_ph in STOP_IDS
    right_is_stop = right_ph in STOP_IDS
    left_is_fric = left_ph in FRICATIVE_IDS
    right_is_fric = right_ph in FRICATIVE_IDS

    # Case 1: Initial/medial stop -> vowel (e.g. d -> o in "dog", k -> a in "cat")
    # Place boundary right where strong voiced low-band energy ramps up after the burst.
    if left_is_stop and right_is_vowel:
        max_low = float(np.max(seg_low)) + 1e-12
        voiced = np.flatnonzero(seg_low >= max_low * 0.22)
        if len(voiced) > 0:
            return float(seg_times[voiced[0]])
        return left_anchor + 0.35 * (right_anchor - left_anchor)

    # Case 2: Vowel -> final/post-vocalic stop (e.g. o -> g in "dog", a -> t in "cat")
    # Place boundary where vowel voiced energy drops sharply into the stop closure.
    if left_is_vowel and right_is_stop:
        max_low = float(np.max(seg_low)) + 1e-12
        # Walk backwards from the closure minimum to find where vowel falls below 25% of peak low energy.
        min_idx = int(np.argmin(seg_rms))
        pre_low = seg_low[: min_idx + 1]
        strong = np.flatnonzero(pre_low >= max_low * 0.28)
        if len(strong) > 0:
            boundary_idx = min(len(seg_times) - 1, int(strong[-1]) + 1)
            return float(seg_times[boundary_idx])
        return float(seg_times[min_idx])

    # Case 3: Fricative -> vowel (e.g. s -> u in "sun", sh -> i in "ship")
    # Place boundary where low-band voiced energy overtakes high-band frication.
    if left_is_fric and right_is_vowel:
        low_norm = seg_low / (float(np.max(seg_low)) + 1e-12)
        high_norm = seg_high / (float(np.max(seg_high)) + 1e-12)
        cross = np.flatnonzero(low_norm > high_norm * 0.65)
        if len(cross) > 0:
            return float(seg_times[cross[0]])
        return mid

    # Case 4: Vowel -> fricative (e.g. i -> sh in "fish", a -> th in "bath")
    if left_is_vowel and right_is_fric:
        low_norm = seg_low / (float(np.max(seg_low)) + 1e-12)
        high_norm = seg_high / (float(np.max(seg_high)) + 1e-12)
        cross = np.flatnonzero(high_norm > low_norm * 0.65)
        if len(cross) > 0:
            return float(seg_times[cross[0]])
        return mid

    # Case 5: Stop -> consonant or consonant -> stop
    if right_is_stop:
        min_idx = int(np.argmin(seg_rms))
        return float(seg_times[min_idx])

    # Default (vowel <-> nasal/liquid, consonant blends):
    # Use log-energy + spectral ratio transition weighted gently toward midpoint.
    log_low = np.log(seg_low + 1e-9)
    log_high = np.log(seg_high + 1e-9)
    diff = np.abs(np.diff(log_low)) + 0.5 * np.abs(np.diff(log_high))
    if len(diff) > 0:
        # Weight toward middle half so we don't hug either anchor.
        center = (len(diff) - 1) / 2.0
        pos_weight = 1.0 - 0.35 * np.abs((np.arange(len(diff)) - center) / max(1.0, center))
        best = int(np.argmax(diff * pos_weight))
        return float(0.5 * (seg_times[best] + seg_times[best + 1]))

    return mid


def align_all_words() -> dict[str, list[tuple[float, float]]]:
    specs = parse_words(WORDS_TS)
    print(f"Loaded {len(specs)} words from {WORDS_TS.name}")

    bundle = torchaudio.pipelines.MMS_FA
    model = bundle.get_model()
    tokenizer = bundle.get_tokenizer()
    aligner = bundle.get_aligner()
    sr_fa = bundle.sample_rate  # 16000

    alignments: dict[str, list[tuple[float, float]]] = {}

    for spec in specs:
        mp3_path = PUBLIC_DIR / spec.audio_path.lstrip("/")
        if not mp3_path.exists():
            raise FileNotFoundError(f"Missing word MP3: {mp3_path}")

        # Decode at 16kHz for MMS_FA and at 24kHz for fine acoustic boundary snapping.
        dec16 = miniaudio.decode_file(
            str(mp3_path),
            output_format=miniaudio.SampleFormat.FLOAT32,
            nchannels=1,
            sample_rate=sr_fa,
        )
        wav16 = np.frombuffer(dec16.samples, dtype=np.float32).copy()

        dec24 = miniaudio.decode_file(
            str(mp3_path),
            output_format=miniaudio.SampleFormat.FLOAT32,
            nchannels=1,
            sample_rate=24000,
        )
        wav24 = np.frombuffer(dec24.samples, dtype=np.float32).copy()
        duration = len(wav24) / 24000.0

        with torch.inference_mode():
            emission, _ = model(torch.from_numpy(wav16).unsqueeze(0))
        tokens = tokenizer([spec.word])
        spans = aligner(emission[0], tokens)[0]
        frame_sec = (len(wav16) / float(sr_fa)) / float(emission.shape[1])

        if len(spans) != len(spec.word):
            raise ValueError(
                f"Span length mismatch for {spec.word!r}: {len(spans)} vs {len(spec.word)}"
            )

        # Group character-level CTC spans into spoken grapheme groups.
        anchors: list[float] = []
        char_cursor = 0
        for g in spec.grapheme_groups:
            g_spans = spans[char_cursor : char_cursor + len(g)]
            char_cursor += len(g)
            t_start = g_spans[0].start * frame_sec
            t_end = g_spans[-1].end * frame_sec
            anchors.append(0.5 * (t_start + t_end))

        times, rms, low_e, high_e, zcr = compute_frame_features(wav24, 24000)
        speech_start, speech_end = find_speech_bounds(times, rms, duration)

        # Ensure anchors stay inside [speech_start, speech_end] and strictly monotonic.
        n_ph = len(spec.canonical_phonemes)
        boundaries: list[float] = [min(speech_start, max(0.0, anchors[0] - 0.025))]
        for i in range(n_ph - 1):
            b = refine_boundary(
                spec.canonical_phonemes[i],
                spec.canonical_phonemes[i + 1],
                anchors[i],
                anchors[i + 1],
                times,
                rms,
                low_e,
                high_e,
                zcr,
            )
            boundaries.append(b)
        boundaries.append(max(speech_end, min(duration, anchors[-1] + 0.035)))

        # Enforce strict minimum segment length (30ms) & clamp inside [0, duration].
        min_seg = 0.032
        boundaries[0] = max(0.0, min(boundaries[0], duration - min_seg * n_ph))
        boundaries[-1] = min(duration, max(boundaries[-1], boundaries[0] + min_seg * n_ph))
        for i in range(1, n_ph):
            lo = boundaries[i - 1] + min_seg
            hi = boundaries[-1] - min_seg * (n_ph - i)
            boundaries[i] = max(lo, min(hi, boundaries[i]))

        segs = [
            (round(boundaries[i], 3), round(boundaries[i + 1], 3))
            for i in range(n_ph)
        ]
        # Verify post-rounding monotonicity.
        for i, (s, e) in enumerate(segs):
            if e <= s:
                raise ValueError(f"Non-monotonic segment in {spec.word}: {segs}")
            if i > 0 and s < segs[i - 1][1]:
                raise ValueError(f"Overlapping segment in {spec.word}: {segs}")

        alignments[spec.word] = segs

    return alignments


def write_ts(alignments: dict[str, list[tuple[float, float]]], out_path: Path) -> None:
    lines = [
        "// Auto-generated by scripts/align_words.py — do not edit by hand.",
        "// Maps each canonical dictionary word to [startSec, endSec] phoneme segments",
        "// aligned to its public/audio/words/<word>.mp3 waveform (1:1 with canonicalPhonemes).",
        "",
        "export type WordAlignmentSegment = readonly [startSec: number, endSec: number];",
        "",
        "export const WORD_ALIGNMENTS: Record<string, readonly WordAlignmentSegment[]> = {",
    ]
    for word, segs in alignments.items():
        seg_str = ", ".join(f"[{s:.3f}, {e:.3f}]" for s, e in segs)
        lines.append(f"  {word}: [{seg_str}],")
    lines.append("};")
    lines.append("")
    out_path.write_text("\n".join(lines), encoding="utf-8")


def main() -> None:
    alignments = align_all_words()
    write_ts(alignments, OUT_TS)
    print(f"Wrote {len(alignments)} alignments to {OUT_TS.relative_to(ROOT)}")

    sample_words = [
        "dog", "cat", "sun", "ship", "cake", "fish", "mom", "boat",
        "rain", "bird", "star", "whale", "box", "queen", "apple", "rabbit",
    ]
    print("\nSample alignments:")
    for w in sample_words:
        if w in alignments:
            segs = alignments[w]
            durs = [round(e - s, 3) for s, e in segs]
            print(f"  {w:8s}: {segs}  (durs={durs})")


if __name__ == "__main__":
    main()
