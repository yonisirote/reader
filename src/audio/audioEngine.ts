/// <reference types="vite/client" />
import { PHONEMES } from '../data/phonemes';
import { getTilePhoneme } from '../data/tiles';
import { matchBuiltWord, type WordTileInstance } from '../engine/wordMatcher';
import { getCustomVoice, trimAudioBufferSilence } from './voiceStore';

let ctx: AudioContext | null = null;
let activePhonemeGain: GainNode | null = null;
let activePhonemeSource: AudioBufferSourceNode | null = null;
let activeWordSource: AudioBufferSourceNode | null = null;

const phonemeCache = new Map<string, AudioBuffer>();
const wordCache = new Map<string, AudioBuffer>();

const DEFAULT_CROSSFADE_MS = 45;

function resolveAssetUrl(assetPath: string): string {
  const base = import.meta.env?.BASE_URL ?? '/';
  const normalizedBase = base.endsWith('/') ? base : `${base}/`;
  return `${normalizedBase}${assetPath.replace(/^\/+/, '')}`;
}

function getAudioContext(): AudioContext | null {
  if (typeof AudioContext === 'undefined') return null;
  if (!ctx) {
    try {
      ctx = new AudioContext();
    } catch {
      return null;
    }
  }
  return ctx;
}

function waitMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Must be called synchronously inside a user gesture (e.g. pointerdown).
 * Creates/resumes the AudioContext and plays a 1-sample silent buffer to
 * unlock audio playback on iOS/Safari.
 */
export function unlock(): void {
  const context = getAudioContext();
  if (!context) return;
  if (context.state === 'suspended') {
    void context.resume().catch(() => {});
  }
  try {
    const sample = context.createBuffer(1, 1, context.sampleRate);
    const source = context.createBufferSource();
    source.buffer = sample;
    source.connect(context.destination);
    source.start(0);
  } catch {
    // Ignore unlock failures.
  }
}

export function invalidatePhonemeCache(phonemeId?: string): void {
  if (phonemeId) {
    phonemeCache.delete(phonemeId);
  } else {
    phonemeCache.clear();
  }
}

function fadeOutActivePhoneme(context: AudioContext, crossfadeMs: number): void {
  if (!activePhonemeGain) return;
  const gain = activePhonemeGain;
  const source = activePhonemeSource;
  const now = context.currentTime;
  const durationSec = Math.max(0.001, crossfadeMs / 1000);
  try {
    gain.gain.cancelScheduledValues(now);
    gain.gain.setValueAtTime(gain.gain.value, now);
    gain.gain.linearRampToValueAtTime(0, now + durationSec);
  } catch {
    // Ignore automation failures.
  }
  if (source) {
    try {
      source.stop(now + durationSec + 0.02);
    } catch {
      // Already stopped.
    }
  }
  activePhonemeGain = null;
  activePhonemeSource = null;
}

function playSoftTone(
  context: AudioContext,
  frequency: number,
  durationSec: number,
  level = 0.06,
): void {
  try {
    const now = context.currentTime;
    const osc = context.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(frequency, now);
    const gain = context.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(level, now + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + durationSec);
    osc.connect(gain);
    gain.connect(context.destination);
    osc.start(now);
    osc.stop(now + durationSec + 0.02);
  } catch {
    // Never throw from fallback sound.
  }
}

function playBellChime(context: AudioContext): void {
  try {
    const now = context.currentTime;
    const partials = [2093.005, 2637.02];
    const end = now + 0.12;
    for (const freq of partials) {
      const osc = context.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now);
      const gain = context.createGain();
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(0.045, now + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, end);
      osc.connect(gain);
      gain.connect(context.destination);
      osc.start(now);
      osc.stop(end + 0.02);
    }
  } catch {
    // Ignore chime failures.
  }
}

async function decodeData(
  context: AudioContext,
  data: ArrayBuffer,
): Promise<AudioBuffer | null> {
  try {
    return await context.decodeAudioData(data.slice(0));
  } catch {
    return null;
  }
}

async function loadPhonemeBuffer(
  context: AudioContext,
  phonemeId: string,
): Promise<AudioBuffer | null> {
  const cached = phonemeCache.get(phonemeId);
  if (cached) return cached;

  // 1. Custom recorded voice from voiceStore.
  try {
    const blob = await getCustomVoice(phonemeId);
    if (blob) {
      const decoded = await decodeData(context, await blob.arrayBuffer());
      if (decoded) {
        const trimmed = trimAudioBufferSilence(context, decoded);
        phonemeCache.set(phonemeId, trimmed);
        return trimmed;
      }
    }
  } catch {
    // Fall through to bundled asset.
  }

  // 2. Bundled Kokoro phoneme audio.
  const def = PHONEMES[phonemeId];
  if (!def || !def.audioPath) return null;
  try {
    const res = await fetch(resolveAssetUrl(def.audioPath));
    if (!res.ok) return null;
    const decoded = await decodeData(context, await res.arrayBuffer());
    if (decoded) {
      phonemeCache.set(phonemeId, decoded);
      return decoded;
    }
  } catch {
    // Network or decode failed.
  }
  return null;
}

async function loadWordBuffer(
  context: AudioContext,
  word: string,
  audioPath: string,
): Promise<AudioBuffer | null> {
  const cached = wordCache.get(word);
  if (cached) return cached;
  try {
    const res = await fetch(resolveAssetUrl(audioPath));
    if (!res.ok) return null;
    const decoded = await decodeData(context, await res.arrayBuffer());
    if (decoded) {
      wordCache.set(word, decoded);
      return decoded;
    }
  } catch {
    // Network or decode failed.
  }
  return null;
}

function speakWithSpeechSynthesis(text: string): Promise<void> {
  if (
    typeof window === 'undefined' ||
    typeof SpeechSynthesisUtterance === 'undefined' ||
    !('speechSynthesis' in window)
  ) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    try {
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = 'en-US';
      utterance.rate = 0.85;
      utterance.onend = finish;
      utterance.onerror = finish;
      window.speechSynthesis.cancel();
      window.speechSynthesis.speak(utterance);
      setTimeout(finish, 3000);
    } catch {
      finish();
    }
  });
}

export async function playPhoneme(
  phonemeId: string,
  opts?: { crossfadeMs?: number; playbackRate?: number },
): Promise<void> {
  const crossfadeMs = opts?.crossfadeMs ?? DEFAULT_CROSSFADE_MS;
  const playbackRate = opts?.playbackRate ?? 1;

  const context = getAudioContext();
  if (!context) return;

  if (phonemeId === 'silent_e') {
    fadeOutActivePhoneme(context, crossfadeMs);
    playBellChime(context);
    return;
  }

  try {
    const buffer = await loadPhonemeBuffer(context, phonemeId);
    if (!buffer) {
      playSoftTone(context, 440, 0.12, 0.05);
      return;
    }
    const now = context.currentTime;
    fadeOutActivePhoneme(context, crossfadeMs);

    const source = context.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = playbackRate;

    const gain = context.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(1, now + 0.008);

    source.connect(gain);
    gain.connect(context.destination);

    activePhonemeGain = gain;
    activePhonemeSource = source;
    source.onended = () => {
      if (activePhonemeGain === gain) activePhonemeGain = null;
      if (activePhonemeSource === source) activePhonemeSource = null;
    };
    source.start(now);
  } catch {
    playSoftTone(context, 440, 0.12, 0.05);
  }
}

export async function playWord(word: string, audioPath?: string): Promise<void> {
  const path = audioPath ?? `/audio/words/${word}.mp3`;
  const context = getAudioContext();
  if (!context) {
    await speakWithSpeechSynthesis(word);
    return;
  }

  try {
    const buffer = await loadWordBuffer(context, word, path);
    if (!buffer) {
      await speakWithSpeechSynthesis(word);
      return;
    }
    const now = context.currentTime;
    fadeOutActivePhoneme(context, DEFAULT_CROSSFADE_MS);
    if (activeWordSource) {
      try {
        activeWordSource.stop(now);
      } catch {
        // Already stopped.
      }
    }

    const source = context.createBufferSource();
    source.buffer = buffer;
    const gain = context.createGain();
    gain.gain.setValueAtTime(1, now);
    source.connect(gain);
    gain.connect(context.destination);
    activeWordSource = source;

    await new Promise<void>((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        if (activeWordSource === source) activeWordSource = null;
        resolve();
      };
      source.onended = finish;
      setTimeout(finish, buffer.duration * 1000 + 500);
      source.start(now);
    });
  } catch {
    await speakWithSpeechSynthesis(word);
  }
}

export async function playStitchedBlend(phonemeIds: string[]): Promise<void> {
  const activeIds = phonemeIds.filter((id) => id !== 'silent_e');
  if (activeIds.length === 0) return;

  const context = getAudioContext();
  if (!context) return;

  try {
    const buffers: AudioBuffer[] = [];
    for (const id of activeIds) {
      const raw = await loadPhonemeBuffer(context, id);
      if (!raw) continue;
      buffers.push(trimAudioBufferSilence(context, raw));
    }
    if (buffers.length === 0) {
      playSoftTone(context, 392, 0.14, 0.05);
      return;
    }

    fadeOutActivePhoneme(context, DEFAULT_CROSSFADE_MS);

    const playbackRate = 1.08;
    const fadeSec = DEFAULT_CROSSFADE_MS / 1000;
    let cursor = context.currentTime + 0.03;
    const startOffset = cursor;
    let lastEnd = cursor;

    for (const buffer of buffers) {
      const duration = buffer.duration / playbackRate;
      const end = cursor + duration;
      const fadeIn = Math.min(0.012, duration * 0.3);
      const fadeOut = Math.min(fadeSec, duration * 0.4);
      const holdUntil = Math.max(cursor + fadeIn, end - fadeOut);

      const source = context.createBufferSource();
      source.buffer = buffer;
      source.playbackRate.value = playbackRate;

      const gain = context.createGain();
      gain.gain.setValueAtTime(0.0001, cursor);
      gain.gain.linearRampToValueAtTime(1, cursor + fadeIn);
      gain.gain.setValueAtTime(1, holdUntil);
      gain.gain.linearRampToValueAtTime(0.0001, end);

      source.connect(gain);
      gain.connect(context.destination);
      source.start(cursor);
      source.stop(end + 0.02);

      lastEnd = Math.max(lastEnd, end);
      cursor = Math.max(cursor + 0.02, end - fadeSec);
    }

    const remainingMs = Math.max(0, (lastEnd - startOffset) * 1000) + 60;
    await waitMs(remainingMs);
  } catch {
    playSoftTone(context, 392, 0.14, 0.05);
  }
}

export async function playSlowThenBlend(
  tiles: WordTileInstance[],
  onHighlightIndex: (idx: number | null) => void,
  onWholeWord?: () => void,
): Promise<void> {
  try {
    for (let i = 0; i < tiles.length; i++) {
      const tile = tiles[i];
      onHighlightIndex(i);
      let phonemeId = 'silent_e';
      try {
        phonemeId = getTilePhoneme(tile.tileId, tile.variantIndex).id;
      } catch {
        // Ignore invalid tile and keep stepping.
      }
      void playPhoneme(phonemeId).catch(() => {});
      await waitMs(360);
    }

    onWholeWord?.();
    const { entry, matchesCanonicalPronunciation } = matchBuiltWord(tiles);
    if (entry && matchesCanonicalPronunciation) {
      await playWord(entry.word, entry.audioPath);
    } else {
      const phonemeIds: string[] = [];
      for (const tile of tiles) {
        try {
          phonemeIds.push(getTilePhoneme(tile.tileId, tile.variantIndex).id);
        } catch {
          // Skip invalid tile.
        }
      }
      await playStitchedBlend(phonemeIds);
    }
  } finally {
    onHighlightIndex(null);
  }
}

// ── Tiny Web Audio SFX helpers ─────────────────────────────────────────────

export function playPopSfx(): void {
  const context = getAudioContext();
  if (!context) return;
  try {
    const now = context.currentTime;
    const osc = context.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(520, now);
    osc.frequency.exponentialRampToValueAtTime(140, now + 0.09);
    const gain = context.createGain();
    gain.gain.setValueAtTime(0.14, now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.1);
    osc.connect(gain);
    gain.connect(context.destination);
    osc.start(now);
    osc.stop(now + 0.12);
  } catch {
    // Ignore SFX failures.
  }
}

export function playWhooshSfx(): void {
  const context = getAudioContext();
  if (!context) return;
  try {
    const now = context.currentTime;
    const length = Math.floor(context.sampleRate * 0.28);
    const buffer = context.createBuffer(1, length, context.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    const source = context.createBufferSource();
    source.buffer = buffer;

    const filter = context.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.value = 1.2;
    filter.frequency.setValueAtTime(500, now);
    filter.frequency.exponentialRampToValueAtTime(2400, now + 0.22);

    const gain = context.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.12, now + 0.06);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.26);

    source.connect(filter);
    filter.connect(gain);
    gain.connect(context.destination);
    source.start(now);
    source.stop(now + 0.3);
  } catch {
    // Ignore SFX failures.
  }
}

export function playSuccessFanfare(): void {
  const context = getAudioContext();
  if (!context) return;
  try {
    const now = context.currentTime;
    const notes = [
      { freq: 523.25, at: 0 },
      { freq: 659.25, at: 0.1 },
      { freq: 783.99, at: 0.2 },
      { freq: 1046.5, at: 0.32 },
    ];
    for (const note of notes) {
      const osc = context.createOscillator();
      osc.type = 'triangle';
      const start = now + note.at;
      const end = start + 0.22;
      osc.frequency.setValueAtTime(note.freq, start);
      const gain = context.createGain();
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.linearRampToValueAtTime(0.09, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, end);
      osc.connect(gain);
      gain.connect(context.destination);
      osc.start(start);
      osc.stop(end + 0.02);
    }
  } catch {
    // Ignore SFX failures.
  }
}

export function playTileSelectChime(): void {
  const context = getAudioContext();
  if (!context) return;
  try {
    const now = context.currentTime;
    for (const [freq, offset] of [
      [880, 0],
      [1318.51, 0.06],
    ] as const) {
      const osc = context.createOscillator();
      osc.type = 'sine';
      const start = now + offset;
      const end = start + 0.1;
      osc.frequency.setValueAtTime(freq, start);
      const gain = context.createGain();
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.linearRampToValueAtTime(0.06, start + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, end);
      osc.connect(gain);
      gain.connect(context.destination);
      osc.start(start);
      osc.stop(end + 0.02);
    }
  } catch {
    // Ignore SFX failures.
  }
}
