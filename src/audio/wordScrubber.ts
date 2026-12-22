import { PHONEMES } from '../data/phonemes';
import type { SoundGroup } from '../engine/phonemeGroups';
import type { TileRect } from '../engine/slideBlend';

export type WordSegment = readonly [startSec: number, endSec: number];

export interface GroupSpan {
  groupIndex: number;
  phonemeId: string;
  isContinuous: boolean;
  isSilent: boolean;
  leftPx: number;
  rightPx: number;
  segment: WordSegment | null;
}

export interface PointerSpanLocation {
  groupIndex: number;
  span: GroupSpan;
  /** 0..1 position across this sound group's visual width. */
  progressInGroup: number;
  /** Mapped audio timestamp in seconds if aligned to a real word segment. */
  audioTimeSec: number | null;
}

export interface SeamlessLoopData {
  /** Onset samples followed seamlessly by the crossfaded loop body. */
  samples: Float32Array;
  /** Loop start index in samples (onset ends here). */
  loopStartSample: number;
  /** Loop end index in samples (equals samples.length). */
  loopEndSample: number;
  /** Whether a seamless sustain loop was built (false for very short clips). */
  isLoopable: boolean;
}

const UNVOICED_CONTINUANTS = new Set(['s', 'sh', 'f', 'th_unvoiced', 'h']);

/**
 * Builds visual bounding spans for each sound group and pairs non-silent groups
 * 1:1 with aligned word audio segments when available.
 */
export function buildGroupSpans(
  groups: readonly SoundGroup[],
  tileRects: readonly TileRect[],
  segments?: readonly WordSegment[] | null,
): GroupSpan[] {
  const spokenCount = groups.reduce(
    (count, g) => count + (PHONEMES[g.phonemeId]?.isSilent ? 0 : 1),
    0,
  );
  const canUseSegments = Boolean(segments && segments.length === spokenCount && spokenCount > 0);
  let spokenCursor = 0;

  return groups.map((group) => {
    let leftPx = Infinity;
    let rightPx = -Infinity;
    for (const tileIdx of group.tileIndices) {
      const rect = tileRects[tileIdx];
      if (!rect) continue;
      if (rect.left < leftPx) leftPx = rect.left;
      if (rect.right > rightPx) rightPx = rect.right;
    }
    if (!Number.isFinite(leftPx) || !Number.isFinite(rightPx)) {
      leftPx = 0;
      rightPx = 0;
    }

    const def = PHONEMES[group.phonemeId];
    const isSilent = Boolean(def?.isSilent);
    const isContinuous = Boolean(def?.isContinuous);

    let segment: WordSegment | null = null;
    if (!isSilent && canUseSegments && segments) {
      segment = segments[spokenCursor] ?? null;
      spokenCursor += 1;
    }

    return {
      groupIndex: group.groupIndex,
      phonemeId: group.phonemeId,
      isContinuous,
      isSilent,
      leftPx,
      rightPx,
      segment,
    };
  });
}

/**
 * Maps a pointer X coordinate on the Blending Rail onto the visual X span of
 * the word tiles so dragging anywhere along the full rail width smoothly covers
 * every letter from left edge to right edge.
 */
export function mapRailXToTileX(
  clientX: number,
  railRect: { left: number; width: number },
  tileRects: readonly TileRect[],
  knobInsetPx = 22,
): number {
  if (tileRects.length === 0 || railRect.width <= 0) return clientX;
  const firstLeft = tileRects[0].left;
  const lastRight = tileRects[tileRects.length - 1].right;
  const wordSpan = lastRight - firstLeft;
  if (wordSpan <= 0) return clientX;

  const usableRailWidth = Math.max(1, railRect.width - knobInsetPx * 2);
  const progress = Math.min(
    1,
    Math.max(0, (clientX - (railRect.left + knobInsetPx)) / usableRailWidth),
  );
  return firstLeft + progress * wordSpan;
}

/**
 * Resolves a horizontal pointer coordinate to the active sound group and
 * continuous fractional progress (0..1) within it, smoothly bridging any
 * inter-tile gaps so sliding never hits silent dead zones.
 */
export function locatePointerInSpans(
  x: number,
  spans: readonly GroupSpan[],
): PointerSpanLocation | null {
  if (spans.length === 0) return null;

  let chosen = spans[0];
  if (x <= spans[0].leftPx) {
    chosen = spans[0];
  } else if (x >= spans[spans.length - 1].rightPx) {
    chosen = spans[spans.length - 1];
  } else {
    for (let i = 0; i < spans.length; i++) {
      const span = spans[i];
      if (x >= span.leftPx && x <= span.rightPx) {
        chosen = span;
        break;
      }
      const next = spans[i + 1];
      if (next && x > span.rightPx && x < next.leftPx) {
        const midpoint = (span.rightPx + next.leftPx) / 2;
        chosen = x <= midpoint ? span : next;
        break;
      }
    }
  }

  const width = chosen.rightPx - chosen.leftPx;
  const progressInGroup =
    width > 0 ? Math.min(1, Math.max(0, (x - chosen.leftPx) / width)) : 0.5;

  let audioTimeSec: number | null = null;
  if (chosen.segment) {
    const [startSec, endSec] = chosen.segment;
    audioTimeSec = startSec + (endSec - startSec) * progressInGroup;
  }

  return {
    groupIndex: chosen.groupIndex,
    span: chosen,
    progressInGroup,
    audioTimeSec,
  };
}

function buildEqualPowerLoop(
  seg: Float32Array,
  sampleRate: number,
): SeamlessLoopData {
  const n = seg.length;
  const cf = Math.min(Math.round(0.018 * sampleRate), Math.floor(n / 4));
  if (cf < 16 || n < cf * 3) {
    return {
      samples: seg.slice(),
      loopStartSample: 0,
      loopEndSample: n,
      isLoopable: false,
    };
  }

  const onsetEnd = Math.floor(n * 0.15);
  const maxBodyEnd = Math.min(n - cf, Math.floor(n * 0.85));
  const loopLen = Math.max(cf * 2, maxBodyEnd - onsetEnd);
  if (onsetEnd + loopLen + cf > n) {
    return {
      samples: seg.slice(),
      loopStartSample: 0,
      loopEndSample: n,
      isLoopable: false,
    };
  }

  const out = new Float32Array(onsetEnd + loopLen);
  out.set(seg.subarray(0, onsetEnd), 0);
  out.set(seg.subarray(onsetEnd, onsetEnd + loopLen), onsetEnd);

  // Equal-power sin/cos crossfade of the tail [onsetEnd+loopLen .. +cf] into
  // the loop head [onsetEnd .. +cf] so wrapping from end -> start is seamless.
  const denom = Math.max(1, cf - 1);
  for (let i = 0; i < cf; i++) {
    const angle = (Math.PI * 0.5 * i) / denom;
    const wIn = Math.sin(angle);
    const wOut = Math.cos(angle);
    out[onsetEnd + i] =
      seg[onsetEnd + i] * wIn + seg[onsetEnd + loopLen + i] * wOut;
  }

  return {
    samples: out,
    loopStartSample: onsetEnd,
    loopEndSample: onsetEnd + loopLen,
    isLoopable: true,
  };
}

/**
 * Builds a single click-free, pitch-locked seamless sustain buffer from a
 * continuous speech segment (vowel, nasal, liquid, or fricative).
 *
 * The returned buffer starts with the natural onset of the segment and flows
 * directly into a phase-matched, RMS-leveled loop (`[loopStartSample, loopEndSample]`)
 * designed to run natively on the Web Audio C++ thread via `source.loop = true`
 * — with zero timers, zero grain clicks, and zero periodic stutter.
 */
export function buildSeamlessLoopSamples(
  sourceSamples: Float32Array,
  sampleRate: number,
  startSec: number,
  endSec: number,
  isUnvoiced = false,
): SeamlessLoopData {
  const s0 = Math.max(0, Math.min(sourceSamples.length, Math.round(startSec * sampleRate)));
  const s1 = Math.max(s0, Math.min(sourceSamples.length, Math.round(endSec * sampleRate)));
  const seg = sourceSamples.subarray(s0, s1);
  const n = seg.length;

  if (n < Math.round(0.035 * sampleRate)) {
    return {
      samples: seg.slice(),
      loopStartSample: 0,
      loopEndSample: n,
      isLoopable: false,
    };
  }

  if (isUnvoiced) {
    return buildEqualPowerLoop(seg, sampleRate);
  }

  // Voiced continuant (vowel, nasal, liquid, voiced fricative):
  // 1. Scan for the steadiest high-periodicity region inside the interior.
  const minLag = Math.max(16, Math.round(sampleRate / 360)); // 360 Hz max F0
  const maxLag = Math.max(minLag + 8, Math.round(sampleRate / 110)); // 110 Hz min F0
  const winLen = Math.max(32, Math.round(0.014 * sampleRate)); // 14ms analysis window

  const loScan = Math.floor(n * 0.12);
  const hiScan = n - maxLag - winLen - Math.floor(n * 0.10);
  if (hiScan <= loScan) {
    return buildEqualPowerLoop(seg, sampleRate);
  }

  let bestScore = -1;
  let bestPos = loScan;
  let bestT0 = Math.round(sampleRate / 210);
  const posStep = Math.max(1, Math.floor((hiScan - loScan) / 18));
  const innerStride = winLen >= 256 ? 4 : 2;
  const lagStep = Math.max(1, Math.round(sampleRate / 24000) * 2);

  for (let pos = loScan; pos < hiScan; pos += posStep) {
    let ae = 0;
    for (let i = 0; i < winLen; i += innerStride) {
      const v = seg[pos + i];
      ae += v * v;
    }
    if (ae < 1e-6) continue;

    let locR = -1;
    let locLag = minLag;
    const lagLimit = Math.min(maxLag, n - pos - winLen);
    for (let lag = minLag; lag < lagLimit; lag += lagStep) {
      let dot = 0;
      let be = 0;
      for (let i = 0; i < winLen; i += innerStride) {
        const a = seg[pos + i];
        const b = seg[pos + lag + i];
        dot += a * b;
        be += b * b;
      }
      const r = dot / (Math.sqrt(ae * be) + 1e-9);
      if (r > locR) {
        locR = r;
        locLag = lag;
      }
    }

    const rms = Math.sqrt(ae / (winLen / innerStride));
    const score = locR * (0.65 + 0.35 * Math.min(1, rms / 0.15));
    if (score > bestScore) {
      bestScore = score;
      bestPos = pos;
      bestT0 = locLag;
    }
  }

  // 2. Refine T0 at single-sample precision around bestPos.
  let aeFull = 0;
  for (let i = 0; i < winLen; i += 2) {
    const v = seg[bestPos + i];
    aeFull += v * v;
  }
  let refinedR = -1;
  let T0 = bestT0;
  const refineLo = Math.max(minLag, bestT0 - lagStep - 2);
  const refineHi = Math.min(maxLag, bestT0 + lagStep + 2);
  for (let lag = refineLo; lag <= refineHi; lag += 1) {
    if (bestPos + lag + winLen >= n) break;
    let dot = 0;
    let be = 0;
    for (let i = 0; i < winLen; i += 2) {
      const a = seg[bestPos + i];
      const b = seg[bestPos + lag + i];
      dot += a * b;
      be += b * b;
    }
    const r = dot / (Math.sqrt(aeFull * be) + 1e-9);
    if (r > refinedR) {
      refinedR = r;
      T0 = lag;
    }
  }

  // If low periodicity (e.g. noisy voiced fricative), use equal-power noise loop.
  if (refinedR < 0.72) {
    return buildEqualPowerLoop(seg, sampleRate);
  }

  // 3. Find the best multi-period loop length L (2..8 pitch periods) whose tail
  // matches the head over 1 exact pitch period `cf = T0`.
  const cf = T0;
  let headE = 0;
  for (let i = 0; i < cf; i += 2) {
    const v = seg[bestPos + i];
    headE += v * v;
  }
  headE += 1e-9;

  let bestL = Math.min(3 * T0, n - bestPos - cf);
  let bestLoopScore = -Infinity;
  const searchHalf = Math.max(2, Math.floor(T0 / 3));

  for (let k = 2; k <= 8; k++) {
    const targetL = k * T0;
    if (bestPos + targetL + cf + searchHalf >= n) break;
    const lLo = Math.max(T0, targetL - searchHalf);
    const lHi = Math.min(n - bestPos - cf, targetL + searchHalf);
    const periodBonus = k >= 3 && k <= 6 ? 0.02 : 0;

    for (let L = lLo; L <= lHi; L += 2) {
      let dot = 0;
      let tailE = 0;
      for (let i = 0; i < cf; i += 2) {
        const a = seg[bestPos + i];
        const b = seg[bestPos + L + i];
        dot += a * b;
        tailE += b * b;
      }
      const r = dot / (Math.sqrt(headE * tailE) + 1e-9);
      if (r + periodBonus > bestLoopScore) {
        bestLoopScore = r + periodBonus;
        bestL = L;
      }
    }
  }

  // Fine single-sample refinement around bestL.
  const fineLo = Math.max(T0, bestL - 2);
  const fineHi = Math.min(n - bestPos - cf, bestL + 2);
  let fineBestL = bestL;
  let fineBestR = -Infinity;
  for (let L = fineLo; L <= fineHi; L += 1) {
    let dot = 0;
    let tailE = 0;
    for (let i = 0; i < cf; i += 1) {
      const a = seg[bestPos + i];
      const b = seg[bestPos + L + i];
      dot += a * b;
      tailE += b * b;
    }
    const r = dot / (Math.sqrt(headE * 2 * tailE) + 1e-9);
    if (r > fineBestR) {
      fineBestR = r;
      fineBestL = L;
    }
  }

  const L = Math.min(fineBestL, n - bestPos - cf);
  if (L < T0) {
    return buildEqualPowerLoop(seg, sampleRate);
  }

  // 4. Gently equalize start/end loudness across the loop so there is zero
  // amplitude pulsing, then cosine-crossfade the 1-period overlap so wrapping
  // from loop[L - 1] -> loop[0] lands on exact original adjacent samples.
  const rawLen = L + cf;
  const raw = new Float32Array(rawLen);
  let startSq = 0;
  let endSq = 0;
  for (let i = 0; i < cf; i++) {
    const a = seg[bestPos + i];
    const b = seg[bestPos + L + i];
    startSq += a * a;
    endSq += b * b;
  }
  const rmsStart = Math.sqrt(startSq / cf) + 1e-6;
  const rmsEnd = Math.sqrt(endSq / cf) + 1e-6;
  const endGain = Math.min(1.45, Math.max(0.7, rmsStart / rmsEnd));
  const invRawDenom = Math.max(1, rawLen - 1);

  for (let i = 0; i < rawLen; i++) {
    const gain = 1 + ((endGain - 1) * i) / invRawDenom;
    raw[i] = seg[bestPos + i] * gain;
  }

  const out = new Float32Array(bestPos + L);
  out.set(seg.subarray(0, bestPos), 0);
  out.set(raw.subarray(0, L), bestPos);

  const cfDenom = Math.max(1, cf - 1);
  for (let i = 0; i < cf; i++) {
    const wIn = 0.5 * (1 - Math.cos((Math.PI * i) / cfDenom));
    const wOut = 1 - wIn;
    out[bestPos + i] = raw[i] * wIn + raw[L + i] * wOut;
  }

  return {
    samples: out,
    loopStartSample: bestPos,
    loopEndSample: bestPos + L,
    isLoopable: true,
  };
}

interface CachedLoopBuffer {
  audioBuffer: AudioBuffer;
  loopStartSec: number;
  loopEndSec: number;
  isLoopable: boolean;
}

function createAudioBufferFromLoop(
  context: AudioContext,
  loop: SeamlessLoopData,
  sampleRate: number,
): CachedLoopBuffer {
  const audioBuffer = context.createBuffer(1, Math.max(1, loop.samples.length), sampleRate);
  audioBuffer.getChannelData(0).set(loop.samples);
  return {
    audioBuffer,
    loopStartSec: loop.loopStartSample / sampleRate,
    loopEndSec: loop.loopEndSample / sampleRate,
    isLoopable: loop.isLoopable,
  };
}

interface ActiveVoice {
  source: AudioBufferSourceNode;
  gain: GainNode;
}

const SUSTAIN_HOLD_FULL_SEC = 1.45;
const SUSTAIN_FADE_TAIL_SEC = 0.75;

/**
 * Smooth, native Web Audio real-word continuous slide engine.
 *
 * Uses pre-aligned phoneme timestamps directly on the real word's decoded
 * AudioBuffer:
 * - Continuous sounds (vowels, fricatives, nasals, liquids) play the natural
 *   coarticulated onset from the real word and seamlessly enter a native C++
 *   pitch-locked `AudioBufferSourceNode` loop (`loop = true`) — completely
 *   eliminating granular buzz, timer jitter, and rhythmic stuttering.
 * - Stop consonants (d, g, b, p, t, k, ch, j, kw, ks) play their crisp
 *   coarticulated onset or release cleanly at 1x speed.
 * - Silent letters (`silent_e`) play a gentle bell chime once on entry.
 */
export class WordSlideScrubber {
  private readonly context: AudioContext;
  private readonly buffer: AudioBuffer;
  private readonly samples: Float32Array;
  private readonly sampleRate: number;
  private readonly masterGain: GainNode;
  private readonly onSilentBell: () => void;

  private readonly loopCache = new Map<number, CachedLoopBuffer>();
  private activeVoice: ActiveVoice | null = null;
  private fadingVoices = new Set<ActiveVoice>();
  private isDisposed = false;
  private activeGroupIndex: number | null = null;

  constructor(
    context: AudioContext,
    buffer: AudioBuffer,
    onSilentBell: () => void,
  ) {
    this.context = context;
    this.buffer = buffer;
    this.samples = buffer.getChannelData(0);
    this.sampleRate = buffer.sampleRate;
    this.onSilentBell = onSilentBell;

    this.masterGain = context.createGain();
    this.masterGain.gain.setValueAtTime(1, context.currentTime);
    this.masterGain.connect(context.destination);
  }

  public update(location: PointerSpanLocation): void {
    if (this.isDisposed) return;

    const { span } = location;
    if (this.activeGroupIndex === span.groupIndex) {
      return;
    }
    this.activeGroupIndex = span.groupIndex;

    if (span.isSilent) {
      this.fadeOutActiveVoice(0.024);
      this.onSilentBell();
      return;
    }

    if (!span.segment) return;
    const [segStart, segEnd] = span.segment;

    if (!span.isContinuous) {
      this.playStopSegment(span.groupIndex, segStart, segEnd);
    } else {
      this.playContinuousSegment(span.groupIndex, span.phonemeId, segStart, segEnd);
    }
  }

  public stop(fadeOutMs = 45): void {
    if (this.isDisposed) return;
    this.isDisposed = true;

    const now = this.context.currentTime;
    const fadeSec = Math.max(0.008, fadeOutMs / 1000);
    try {
      this.masterGain.gain.cancelScheduledValues(now);
      this.masterGain.gain.setValueAtTime(this.masterGain.gain.value, now);
      this.masterGain.gain.linearRampToValueAtTime(0.0001, now + fadeSec);
    } catch {
      // Ignore automation errors on closing contexts.
    }

    window.setTimeout(() => {
      this.hardStopAll();
      try {
        this.masterGain.disconnect();
      } catch {
        // Ignore.
      }
    }, Math.ceil(fadeSec * 1000) + 40);
  }

  private playStopSegment(groupIndex: number, segStart: number, segEnd: number): void {
    const now = this.context.currentTime;
    this.fadeOutActiveVoice(0.022);

    const isFirstGroup = groupIndex === 0;
    const startSec = Math.max(0, segStart - (isFirstGroup ? 0.004 : 0.016));
    const endSec = Math.min(
      this.buffer.duration,
      segEnd + (isFirstGroup ? 0.016 : 0.038),
    );
    const playDur = Math.max(0.04, endSec - startSec);

    const source = this.context.createBufferSource();
    source.buffer = this.buffer;

    const gain = this.context.createGain();
    const fadeIn = Math.min(0.012, playDur * 0.25);
    const fadeOut = Math.min(0.024, playDur * 0.35);
    const holdUntil = Math.max(now + fadeIn, now + playDur - fadeOut);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(1, now + fadeIn);
    gain.gain.setValueAtTime(1, holdUntil);
    gain.gain.linearRampToValueAtTime(0.0001, now + playDur);

    source.connect(gain);
    gain.connect(this.masterGain);

    const voice: ActiveVoice = { source, gain };
    this.activeVoice = voice;
    source.onended = () => {
      if (this.activeVoice === voice) this.activeVoice = null;
      this.fadingVoices.delete(voice);
      try {
        gain.disconnect();
      } catch {
        // Ignore.
      }
    };

    try {
      source.start(now, startSec, playDur + 0.01);
    } catch {
      if (this.activeVoice === voice) this.activeVoice = null;
    }
  }

  private playContinuousSegment(
    groupIndex: number,
    phonemeId: string,
    segStart: number,
    segEnd: number,
  ): void {
    const now = this.context.currentTime;
    this.fadeOutActiveVoice(0.024);

    let cached = this.loopCache.get(groupIndex);
    if (!cached) {
      const loopData = buildSeamlessLoopSamples(
        this.samples,
        this.sampleRate,
        segStart,
        segEnd,
        UNVOICED_CONTINUANTS.has(phonemeId),
      );
      cached = createAudioBufferFromLoop(this.context, loopData, this.sampleRate);
      this.loopCache.set(groupIndex, cached);
    }

    const source = this.context.createBufferSource();
    source.buffer = cached.audioBuffer;
    if (cached.isLoopable) {
      source.loop = true;
      source.loopStart = cached.loopStartSec;
      source.loopEnd = cached.loopEndSec;
    }

    const gain = this.context.createGain();
    const fadeIn = 0.014;
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(1, now + fadeIn);

    if (cached.isLoopable) {
      // Hold smoothly at full volume, then taper off gently like a natural breath
      // if the child leaves their finger parked indefinitely on one letter.
      gain.gain.setValueAtTime(1, now + SUSTAIN_HOLD_FULL_SEC);
      gain.gain.linearRampToValueAtTime(
        0.0001,
        now + SUSTAIN_HOLD_FULL_SEC + SUSTAIN_FADE_TAIL_SEC,
      );
    }

    source.connect(gain);
    gain.connect(this.masterGain);

    const voice: ActiveVoice = { source, gain };
    this.activeVoice = voice;
    source.onended = () => {
      if (this.activeVoice === voice) this.activeVoice = null;
      this.fadingVoices.delete(voice);
      try {
        gain.disconnect();
      } catch {
        // Ignore.
      }
    };

    try {
      source.start(now);
      if (cached.isLoopable) {
        source.stop(now + SUSTAIN_HOLD_FULL_SEC + SUSTAIN_FADE_TAIL_SEC + 0.03);
      }
    } catch {
      if (this.activeVoice === voice) this.activeVoice = null;
    }
  }

  private fadeOutActiveVoice(fadeSec: number): void {
    const voice = this.activeVoice;
    if (!voice) return;
    this.activeVoice = null;
    this.fadingVoices.add(voice);

    const now = this.context.currentTime;
    try {
      voice.gain.gain.cancelScheduledValues(now);
      voice.gain.gain.setValueAtTime(voice.gain.gain.value, now);
      voice.gain.gain.linearRampToValueAtTime(0.0001, now + fadeSec);
    } catch {
      // Ignore automation errors.
    }
    try {
      voice.source.stop(now + fadeSec + 0.015);
    } catch {
      // Already stopped.
    }
  }

  private hardStopAll(): void {
    const voices = [...this.fadingVoices];
    if (this.activeVoice) voices.push(this.activeVoice);
    this.activeVoice = null;
    this.fadingVoices.clear();
    for (const v of voices) {
      try {
        v.source.stop();
      } catch {
        // Ignore.
      }
      try {
        v.gain.disconnect();
      } catch {
        // Ignore.
      }
    }
  }
}

const phonemeLoopCache = new WeakMap<AudioBuffer, CachedLoopBuffer>();

/**
 * Fallback continuous phoneme slide scrubber for made-up / unrecognized words
 * or manually overridden phoneme variants.
 *
 * Uses the exact same native C++ pitch-locked seamless looping engine as
 * WordSlideScrubber so holding on any continuous phoneme (vowels, s, f, m, n,
 * l, r, v, z, sh, th, ng) is 100% smooth and stutter-free.
 */
export class PhonemeSlideScrubber {
  private readonly context: AudioContext;
  private readonly loadPhoneme: (phonemeId: string) => Promise<AudioBuffer | null>;
  private readonly onSilentBell: () => void;
  private readonly masterGain: GainNode;

  private isDisposed = false;
  private activeGroupIndex: number | null = null;
  private activeToken = 0;
  private activeVoice: ActiveVoice | null = null;
  private fadingVoices = new Set<ActiveVoice>();

  constructor(
    context: AudioContext,
    loadPhoneme: (phonemeId: string) => Promise<AudioBuffer | null>,
    onSilentBell: () => void,
  ) {
    this.context = context;
    this.loadPhoneme = loadPhoneme;
    this.onSilentBell = onSilentBell;

    this.masterGain = context.createGain();
    this.masterGain.gain.setValueAtTime(1, context.currentTime);
    this.masterGain.connect(context.destination);
  }

  public update(location: PointerSpanLocation): void {
    if (this.isDisposed) return;

    const { span } = location;
    if (this.activeGroupIndex === span.groupIndex) {
      return;
    }
    this.activeGroupIndex = span.groupIndex;
    this.activeToken += 1;
    const token = this.activeToken;

    this.fadeOutActiveVoice(0.028);

    if (span.isSilent) {
      this.onSilentBell();
      return;
    }

    void this.loadPhoneme(span.phonemeId).then((buffer) => {
      if (this.isDisposed || this.activeToken !== token || !buffer) return;
      this.startPhoneme(buffer, span.phonemeId, span.isContinuous);
    });
  }

  public stop(fadeOutMs = 45): void {
    if (this.isDisposed) return;
    this.isDisposed = true;

    const now = this.context.currentTime;
    const fadeSec = Math.max(0.008, fadeOutMs / 1000);
    try {
      this.masterGain.gain.cancelScheduledValues(now);
      this.masterGain.gain.setValueAtTime(this.masterGain.gain.value, now);
      this.masterGain.gain.linearRampToValueAtTime(0.0001, now + fadeSec);
    } catch {
      // Ignore automation errors.
    }

    window.setTimeout(() => {
      this.hardStopAll();
      try {
        this.masterGain.disconnect();
      } catch {
        // Ignore.
      }
    }, Math.ceil(fadeSec * 1000) + 40);
  }

  private startPhoneme(
    buffer: AudioBuffer,
    phonemeId: string,
    isContinuous: boolean,
  ): void {
    const now = this.context.currentTime;
    const source = this.context.createBufferSource();
    const gain = this.context.createGain();

    let isLooping = false;
    if (isContinuous && buffer.duration >= 0.12) {
      let cached = phonemeLoopCache.get(buffer);
      if (!cached) {
        const samples = buffer.getChannelData(0);
        const loopData = buildSeamlessLoopSamples(
          samples,
          buffer.sampleRate,
          0.012,
          Math.max(0.06, buffer.duration - 0.02),
          UNVOICED_CONTINUANTS.has(phonemeId),
        );
        cached = createAudioBufferFromLoop(this.context, loopData, buffer.sampleRate);
        phonemeLoopCache.set(buffer, cached);
      }
      source.buffer = cached.audioBuffer;
      if (cached.isLoopable) {
        source.loop = true;
        source.loopStart = cached.loopStartSec;
        source.loopEnd = cached.loopEndSec;
        isLooping = true;
      }
    } else {
      source.buffer = buffer;
    }

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(1, now + 0.012);
    if (isLooping) {
      gain.gain.setValueAtTime(1, now + SUSTAIN_HOLD_FULL_SEC);
      gain.gain.linearRampToValueAtTime(
        0.0001,
        now + SUSTAIN_HOLD_FULL_SEC + SUSTAIN_FADE_TAIL_SEC,
      );
    }

    source.connect(gain);
    gain.connect(this.masterGain);

    const voice: ActiveVoice = { source, gain };
    this.activeVoice = voice;
    source.onended = () => {
      if (this.activeVoice === voice) this.activeVoice = null;
      this.fadingVoices.delete(voice);
      try {
        gain.disconnect();
      } catch {
        // Ignore.
      }
    };

    try {
      source.start(now);
      if (isLooping) {
        source.stop(now + SUSTAIN_HOLD_FULL_SEC + SUSTAIN_FADE_TAIL_SEC + 0.03);
      }
    } catch {
      if (this.activeVoice === voice) this.activeVoice = null;
    }
  }

  private fadeOutActiveVoice(fadeSec: number): void {
    const voice = this.activeVoice;
    if (!voice) return;
    this.activeVoice = null;
    this.fadingVoices.add(voice);

    const now = this.context.currentTime;
    try {
      voice.gain.gain.cancelScheduledValues(now);
      voice.gain.gain.setValueAtTime(voice.gain.gain.value, now);
      voice.gain.gain.linearRampToValueAtTime(0.0001, now + fadeSec);
    } catch {
      // Ignore automation errors.
    }
    try {
      voice.source.stop(now + fadeSec + 0.015);
    } catch {
      // Already stopped.
    }
  }

  private hardStopAll(): void {
    const voices = [...this.fadingVoices];
    if (this.activeVoice) voices.push(this.activeVoice);
    this.activeVoice = null;
    this.fadingVoices.clear();
    for (const v of voices) {
      try {
        v.source.stop();
      } catch {
        // Ignore.
      }
      try {
        v.gain.disconnect();
      } catch {
        // Ignore.
      }
    }
  }
}
