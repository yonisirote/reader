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
  const progress = Math.min(1, Math.max(0, (clientX - (railRect.left + knobInsetPx)) / usableRailWidth));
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

/**
 * WSOLA (Waveform Similarity Overlap-Add) phase matcher.
 *
 * Searches within ±searchRadius around targetStart to find the sample offset
 * whose waveform best correlates with the natural continuation of the previous
 * grain (prevNaturalStart). This keeps pitch natural and prevents metallic
 * phase cancellation when stretching or sustaining voiced speech.
 */
export function findBestWsolaOffset(
  samples: Float32Array,
  prevNaturalStart: number,
  targetStart: number,
  compareLen: number,
  searchRadius: number,
  minStart: number,
  maxStart: number,
): number {
  const safeMin = Math.max(0, Math.floor(minStart));
  const safeMax = Math.max(
    safeMin,
    Math.min(Math.floor(maxStart), samples.length - compareLen - 1),
  );
  if (safeMax <= safeMin || compareLen <= 4) {
    return safeMin;
  }

  const clampedTarget = Math.min(safeMax, Math.max(safeMin, Math.round(targetStart)));
  const clampedNatural = Math.min(safeMax, Math.max(safeMin, Math.round(prevNaturalStart)));

  // If moving near 1x speed, stay locked to the exact natural continuation for
  // bit-exact zero-artifact reconstruction of the original recording.
  if (Math.abs(clampedTarget - clampedNatural) <= Math.max(4, Math.floor(compareLen * 0.14))) {
    return clampedNatural;
  }

  const lo = Math.max(safeMin, clampedTarget - Math.floor(searchRadius));
  const hi = Math.min(safeMax, clampedTarget + Math.floor(searchRadius));
  if (lo >= hi) return clampedTarget;

  // Compute reference energy (subsampled by 4 for fast inner loop).
  const step = compareLen >= 128 ? 4 : 2;
  let refEnergy = 0;
  for (let i = 0; i < compareLen; i += step) {
    const v = samples[clampedNatural + i];
    refEnergy += v * v;
  }
  if (refEnergy < 1e-7) {
    return clampedTarget;
  }

  const invRadius = searchRadius > 0 ? 1 / searchRadius : 0;

  const scoreCandidate = (cand: number, stride: number): number => {
    let dot = 0;
    let candEnergy = 0;
    for (let i = 0; i < compareLen; i += stride) {
      const a = samples[clampedNatural + i];
      const b = samples[cand + i];
      dot += a * b;
      candEnergy += b * b;
    }
    const denom = Math.sqrt(refEnergy * (stride === step ? candEnergy : candEnergy * (stride / step))) + 1e-9;
    const corr = dot / denom;
    // Gentle bias toward targetStart so unvoiced/noisy regions stay anchored.
    const distPenalty = 0.06 * Math.abs(cand - clampedTarget) * invRadius;
    return corr - distPenalty;
  };

  // Coarse pass (step 2 samples)
  let bestOffset = clampedTarget;
  let bestScore = -Infinity;
  for (let cand = lo; cand <= hi; cand += 2) {
    const s = scoreCandidate(cand, step);
    if (s > bestScore) {
      bestScore = s;
      bestOffset = cand;
    }
  }

  // Fine pass (±2 samples at single-sample resolution)
  const fineLo = Math.max(lo, bestOffset - 2);
  const fineHi = Math.min(hi, bestOffset + 2);
  // Recompute full-resolution reference energy for fine pass.
  let fineRefEnergy = 0;
  for (let i = 0; i < compareLen; i += 2) {
    const v = samples[clampedNatural + i];
    fineRefEnergy += v * v;
  }
  let fineBestOffset = bestOffset;
  let fineBestScore = -Infinity;
  for (let cand = fineLo; cand <= fineHi; cand += 1) {
    let dot = 0;
    let candEnergy = 0;
    for (let i = 0; i < compareLen; i += 2) {
      const a = samples[clampedNatural + i];
      const b = samples[cand + i];
      dot += a * b;
      candEnergy += b * b;
    }
    const corr = dot / (Math.sqrt(fineRefEnergy * candEnergy) + 1e-9);
    const distPenalty = 0.06 * Math.abs(cand - clampedTarget) * invRadius;
    const score = corr - distPenalty;
    if (score > fineBestScore) {
      fineBestScore = score;
      fineBestOffset = cand;
    }
  }

  return fineBestOffset;
}

/**
 * Generates a Hann window gain curve for 50% overlap-add grains.
 * Adjacent grains spaced by grainDuration / 2 sum identically to 1.0.
 */
function createHannCurve(length = 128): Float32Array<ArrayBuffer> {
  const curve = new Float32Array(new ArrayBuffer(length * 4));
  for (let i = 0; i < length; i++) {
    const phase = i / (length - 1);
    curve[i] = 0.5 * (1 - Math.cos(2 * Math.PI * phase));
  }
  return curve;
}

const HANN_CURVE = createHannCurve(128);

const GRAIN_DURATION_SEC = 0.052; // 52ms window
const GRAIN_HOP_SEC = GRAIN_DURATION_SEC / 2; // 26ms hop (50% overlap -> unity sum)
const WSOLA_SEARCH_RADIUS_SEC = 0.012; // ±12ms (~2.5 pitch periods for female voice)
const LOOKAHEAD_SEC = 0.068; // Schedule slightly ahead for jitter-free audio
const SCHEDULER_INTERVAL_MS = 18;
const IDLE_HOLD_SOFTEN_MS = 750;
const IDLE_HOLD_SILENCE_MS = 1800;

interface ActiveGrain {
  source: AudioBufferSourceNode;
  gain: GainNode;
}

/**
 * Pitch-preserving real-word continuous slide scrubber.
 *
 * Drives Web Audio playback directly from the real word's decoded AudioBuffer
 * using pre-aligned phoneme timestamps:
 * - Continuous sounds (vowels, fricatives, nasals, liquids) are smoothly
 *   stretched and sustained at natural pitch using phase-locked WSOLA grains.
 * - Stop consonants (d, g, b, p, t, k, ch, j, kw, ks) play their natural
 *   coarticulated onset/release cleanly at 1x speed without stuttering.
 * - Silent letters (silent_e) fire a gentle bell chime callback.
 */
export class WordSlideScrubber {
  private readonly context: AudioContext;
  private readonly buffer: AudioBuffer;
  private readonly samples: Float32Array;
  private readonly sampleRate: number;
  private readonly masterGain: GainNode;
  private readonly onSilentBell: () => void;

  private schedulerTimer: number | null = null;
  private activeGrains = new Set<ActiveGrain>();
  private activeStopSource: AudioBufferSourceNode | null = null;
  private activeStopGain: GainNode | null = null;

  private isDisposed = false;
  private isGrainRunning = false;
  private nextGrainCtxTime = 0;
  private prevGrainReadSample = -1;

  private currentSpan: GroupSpan | null = null;
  private targetAudioTimeSec = 0;
  private smoothedAudioTimeSec = 0;
  private lastPointerMoveMs = 0;
  private holdPhase = 0;
  private lastStopGroupIndex: number | null = null;
  private lastSilentGroupIndex: number | null = null;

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

  /**
   * Updates the scrubber from the latest pointer position mapped onto the
   * word's sound group spans.
   */
  public update(location: PointerSpanLocation, nowMs = performance.now()): void {
    if (this.isDisposed) return;

    const { span, audioTimeSec } = location;
    const prevGroupIndex = this.currentSpan?.groupIndex ?? null;
    const enteredNewGroup = prevGroupIndex !== span.groupIndex;

    this.lastPointerMoveMs = nowMs;
    this.currentSpan = span;

    // Silent E: chime once on entry, pause grain stream cleanly.
    if (span.isSilent) {
      this.stopGrainLoop();
      if (this.lastSilentGroupIndex !== span.groupIndex) {
        this.lastSilentGroupIndex = span.groupIndex;
        this.onSilentBell();
      }
      return;
    }
    this.lastSilentGroupIndex = null;

    if (!span.segment || audioTimeSec === null) return;
    const [segStart, segEnd] = span.segment;

    // Stop consonants (d, g, b, p, t, k, ch, j, kw, ks):
    // Play the natural coarticulated burst/release cleanly at 1x speed when
    // entered rather than stretching an impulsive burst.
    if (!span.isContinuous) {
      this.stopGrainLoop();
      if (enteredNewGroup || this.lastStopGroupIndex !== span.groupIndex) {
        this.lastStopGroupIndex = span.groupIndex;
        this.playStopSegment(span.groupIndex, segStart, segEnd);
      }
      return;
    }

    // Continuous segment (vowels, diphthongs, fricatives, nasals, liquids):
    this.lastStopGroupIndex = null;
    this.targetAudioTimeSec = audioTimeSec;

    if (!this.isGrainRunning) {
      // Seamless handoff from an active initial stop (e.g. d -> o in "dog"):
      // Let the stop fade briefly while WSOLA picks up right at segStart.
      const startTime = enteredNewGroup
        ? Math.max(segStart, Math.min(segEnd, audioTimeSec))
        : audioTimeSec;
      this.smoothedAudioTimeSec = startTime;
      this.fadeOutActiveStop(0.022);
      this.startGrainLoop(startTime);
    }
  }

  /**
   * Stops playback gracefully with a short fade-out so there are no clicks.
   */
  public stop(fadeOutMs = 45): void {
    if (this.isDisposed) return;
    this.isDisposed = true;
    this.stopGrainLoop();

    const now = this.context.currentTime;
    const fadeSec = Math.max(0.008, fadeOutMs / 1000);
    try {
      this.masterGain.gain.cancelScheduledValues(now);
      this.masterGain.gain.setValueAtTime(this.masterGain.gain.value, now);
      this.masterGain.gain.linearRampToValueAtTime(0.0001, now + fadeSec);
    } catch {
      // Ignore Web Audio automation errors on closing contexts.
    }

    const cleanupDelayMs = Math.ceil(fadeSec * 1000) + 40;
    window.setTimeout(() => {
      this.hardStopNodes();
      try {
        this.masterGain.disconnect();
      } catch {
        // Already disconnected.
      }
    }, cleanupDelayMs);
  }

  private playStopSegment(groupIndex: number, segStart: number, segEnd: number): void {
    const now = this.context.currentTime;
    this.fadeOutActiveStop(0.018);

    const isFirstGroup = groupIndex === 0;
    const segDur = Math.max(0.035, segEnd - segStart);
    // For word-initial stops, include a tiny 16ms feather into the following vowel
    // so it sounds coarticulated (not clipped) and hands off naturally.
    // For final/medial stops, include a clean margin so the consonant release completes.
    const startSec = Math.max(0, segStart - (isFirstGroup ? 0.004 : 0.014));
    const endSec = Math.min(
      this.buffer.duration,
      segEnd + (isFirstGroup ? 0.016 : 0.035),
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

    this.activeStopSource = source;
    this.activeStopGain = gain;

    source.onended = () => {
      if (this.activeStopSource === source) {
        this.activeStopSource = null;
        this.activeStopGain = null;
      }
      try {
        gain.disconnect();
      } catch {
        // Ignore disconnect errors.
      }
    };

    try {
      source.start(now, startSec, playDur + 0.01);
    } catch {
      // Ignore start failures.
    }

    // Track read cursor so a following continuous segment starts coherently.
    this.prevGrainReadSample = Math.round(
      Math.min(this.buffer.length - 1, (startSec + segDur * 0.65) * this.sampleRate),
    );
  }

  private fadeOutActiveStop(fadeSec: number): void {
    const gain = this.activeStopGain;
    const source = this.activeStopSource;
    if (!gain) return;
    const now = this.context.currentTime;
    try {
      gain.gain.cancelScheduledValues(now);
      gain.gain.setValueAtTime(gain.gain.value, now);
      gain.gain.linearRampToValueAtTime(0.0001, now + fadeSec);
    } catch {
      // Ignore automation errors.
    }
    if (source) {
      try {
        source.stop(now + fadeSec + 0.015);
      } catch {
        // Already stopped.
      }
    }
    this.activeStopGain = null;
    this.activeStopSource = null;
  }

  private startGrainLoop(initialAudioTimeSec: number): void {
    if (this.isDisposed) return;
    this.isGrainRunning = true;
    this.nextGrainCtxTime = this.context.currentTime + 0.006;
    this.prevGrainReadSample = Math.round(initialAudioTimeSec * this.sampleRate);
    this.holdPhase = 0;

    this.scheduleGrains();
    if (this.schedulerTimer === null) {
      this.schedulerTimer = window.setInterval(() => {
        this.scheduleGrains();
      }, SCHEDULER_INTERVAL_MS);
    }
  }

  private stopGrainLoop(): void {
    this.isGrainRunning = false;
    if (this.schedulerTimer !== null) {
      window.clearInterval(this.schedulerTimer);
      this.schedulerTimer = null;
    }
  }

  private scheduleGrains(): void {
    if (this.isDisposed || !this.isGrainRunning || !this.currentSpan?.segment) {
      return;
    }

    const now = this.context.currentTime;
    const nowMs = performance.now();
    const idleMs = nowMs - this.lastPointerMoveMs;

    // Gentle auto-taper if the finger stays completely motionless on one spot.
    let idleGain = 1;
    if (idleMs > IDLE_HOLD_SILENCE_MS) {
      return;
    } else if (idleMs > IDLE_HOLD_SOFTEN_MS) {
      const t = (idleMs - IDLE_HOLD_SOFTEN_MS) / (IDLE_HOLD_SILENCE_MS - IDLE_HOLD_SOFTEN_MS);
      idleGain = Math.max(0.001, 1 - t);
    }

    const [segStart, segEnd] = this.currentSpan.segment;
    const segDur = Math.max(0.04, segEnd - segStart);
    const grainLenSamples = Math.round(GRAIN_DURATION_SEC * this.sampleRate);
    const hopSamples = Math.round(GRAIN_HOP_SEC * this.sampleRate);
    const searchRadiusSamples = Math.round(WSOLA_SEARCH_RADIUS_SEC * this.sampleRate);

    // Safe sustain window inside the continuous segment so pausing near an edge
    // sustains the clean interior of the vowel/continuant rather than a stop transition.
    const edgeMargin = Math.min(0.028, segDur * 0.16);
    const coreStartSec = Math.min(segEnd - 0.02, segStart + edgeMargin);
    const coreEndSec = Math.max(coreStartSec + 0.015, segEnd - edgeMargin);

    if (this.nextGrainCtxTime < now) {
      this.nextGrainCtxTime = now + 0.004;
    }

    while (this.nextGrainCtxTime < now + LOOKAHEAD_SEC) {
      // Smoothly follow pointer target time to prevent touch-jitter warble.
      const followAlpha = 0.42;
      this.smoothedAudioTimeSec +=
        (this.targetAudioTimeSec - this.smoothedAudioTimeSec) * followAlpha;

      let desiredSec = this.smoothedAudioTimeSec;
      if (idleMs > 75) {
        // Gentle micro-oscillation inside the vowel core when held still so
        // sustained vowels sound lush and organic instead of buzzy.
        const clampedCore = Math.min(coreEndSec, Math.max(coreStartSec, desiredSec));
        const maxDrift = Math.min(0.028, (coreEndSec - coreStartSec) * 0.4);
        this.holdPhase += 0.45;
        desiredSec = clampedCore + Math.sin(this.holdPhase) * maxDrift;
      }

      const maxPlayableSec = Math.max(0, this.buffer.duration - GRAIN_DURATION_SEC - 0.004);
      const minBoundSec = Math.max(0, Math.min(maxPlayableSec, segStart - 0.008));
      const maxBoundSec = Math.max(
        minBoundSec,
        Math.min(maxPlayableSec, segEnd - GRAIN_DURATION_SEC * 0.35),
      );

      const minSample = Math.round(minBoundSec * this.sampleRate);
      const maxSample = Math.round(maxBoundSec * this.sampleRate);
      const targetSample = Math.round(
        Math.min(maxBoundSec, Math.max(minBoundSec, desiredSec)) * this.sampleRate,
      );

      let readSample = targetSample;
      if (this.prevGrainReadSample >= 0) {
        const naturalNext = this.prevGrainReadSample + hopSamples;
        readSample = findBestWsolaOffset(
          this.samples,
          naturalNext,
          targetSample,
          hopSamples,
          searchRadiusSamples,
          minSample,
          maxSample,
        );
      }

      const offsetSec = Math.max(
        0,
        Math.min(this.buffer.duration - 0.015, readSample / this.sampleRate),
      );
      const grainDur = Math.min(GRAIN_DURATION_SEC, this.buffer.duration - offsetSec);
      if (grainDur > 0.012) {
        this.emitGrain(this.nextGrainCtxTime, offsetSec, grainDur, idleGain);
      }

      this.prevGrainReadSample = readSample;
      this.nextGrainCtxTime += GRAIN_HOP_SEC;

      // Guard against runaway loops if sampleRate or grainLen is tiny.
      if (grainLenSamples <= 0) break;
    }
  }

  private emitGrain(
    startCtxTime: number,
    offsetSec: number,
    durationSec: number,
    level: number,
  ): void {
    const source = this.context.createBufferSource();
    source.buffer = this.buffer;

    const gain = this.context.createGain();
    let curve: Float32Array<ArrayBuffer> = HANN_CURVE;
    if (level < 0.995) {
      curve = new Float32Array(new ArrayBuffer(HANN_CURVE.length * 4));
      for (let i = 0; i < HANN_CURVE.length; i++) {
        curve[i] = HANN_CURVE[i] * level;
      }
    }

    try {
      gain.gain.setValueAtTime(0, startCtxTime);
      gain.gain.setValueCurveAtTime(curve, startCtxTime, durationSec);
    } catch {
      gain.gain.setValueAtTime(level, startCtxTime);
    }

    source.connect(gain);
    gain.connect(this.masterGain);

    const record: ActiveGrain = { source, gain };
    this.activeGrains.add(record);
    source.onended = () => {
      this.activeGrains.delete(record);
      try {
        gain.disconnect();
      } catch {
        // Ignore disconnect errors.
      }
    };

    try {
      source.start(startCtxTime, offsetSec, durationSec + 0.004);
    } catch {
      this.activeGrains.delete(record);
    }
  }

  private hardStopNodes(): void {
    for (const grain of this.activeGrains) {
      try {
        grain.source.stop();
      } catch {
        // Already stopped.
      }
      try {
        grain.gain.disconnect();
      } catch {
        // Already disconnected.
      }
    }
    this.activeGrains.clear();
    if (this.activeStopSource) {
      try {
        this.activeStopSource.stop();
      } catch {
        // Already stopped.
      }
      this.activeStopSource = null;
    }
    if (this.activeStopGain) {
      try {
        this.activeStopGain.disconnect();
      } catch {
        // Already disconnected.
      }
      this.activeStopGain = null;
    }
  }
}

/**
 * Fallback continuous phoneme scrubber for made-up / unrecognized words or
 * manually overridden phoneme variants.
 *
 * Plays each phoneme cleanly on entry and, for continuous phonemes (vowels,
 * s, f, m, n, l, r, v, z, sh, th, ng), smoothly sustains the steady core via
 * WSOLA while the child slides slowly across the tile instead of cutting off.
 */
export class PhonemeSlideScrubber {
  private readonly context: AudioContext;
  private readonly loadPhoneme: (phonemeId: string) => Promise<AudioBuffer | null>;
  private readonly onSilentBell: () => void;
  private readonly masterGain: GainNode;

  private isDisposed = false;
  private activeGroupIndex: number | null = null;
  private activeToken = 0;
  private currentBuffer: AudioBuffer | null = null;
  private currentSamples: Float32Array | null = null;
  private currentIsContinuous = false;
  private schedulerTimer: number | null = null;
  private activeGrains = new Set<ActiveGrain>();
  private activeOneShotSource: AudioBufferSourceNode | null = null;
  private activeOneShotGain: GainNode | null = null;
  private nextGrainCtxTime = 0;
  private prevGrainReadSample = -1;
  private holdPhase = 0;
  private lastMoveMs = 0;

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

  public update(location: PointerSpanLocation, nowMs = performance.now()): void {
    if (this.isDisposed) return;
    this.lastMoveMs = nowMs;

    const { span } = location;
    if (this.activeGroupIndex === span.groupIndex) {
      return;
    }
    this.activeGroupIndex = span.groupIndex;
    this.activeToken += 1;
    const token = this.activeToken;

    this.stopCurrentGrainLoop();
    this.fadeOutOneShot(0.032);

    if (span.isSilent) {
      this.onSilentBell();
      return;
    }

    void this.loadPhoneme(span.phonemeId).then((buffer) => {
      if (this.isDisposed || this.activeToken !== token || !buffer) return;
      this.startPhoneme(buffer, span.isContinuous);
    });
  }

  public stop(fadeOutMs = 45): void {
    if (this.isDisposed) return;
    this.isDisposed = true;
    this.stopCurrentGrainLoop();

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
      for (const g of this.activeGrains) {
        try {
          g.source.stop();
          g.gain.disconnect();
        } catch {
          // Ignore.
        }
      }
      this.activeGrains.clear();
      if (this.activeOneShotSource) {
        try {
          this.activeOneShotSource.stop();
        } catch {
          // Ignore.
        }
      }
      try {
        this.masterGain.disconnect();
      } catch {
        // Ignore.
      }
    }, Math.ceil(fadeSec * 1000) + 40);
  }

  private startPhoneme(buffer: AudioBuffer, isContinuous: boolean): void {
    this.currentBuffer = buffer;
    this.currentSamples = buffer.getChannelData(0);
    this.currentIsContinuous = isContinuous;

    // For stops or very short buffers, play a clean one-shot.
    if (!isContinuous || buffer.duration < 0.14) {
      this.playOneShot(buffer);
      return;
    }

    // For continuous phonemes, start playing the onset naturally and seamlessly
    // sustain the middle core with WSOLA grains while the finger remains on tile.
    this.nextGrainCtxTime = this.context.currentTime + 0.006;
    this.prevGrainReadSample = Math.round(Math.min(0.02, buffer.duration * 0.08) * buffer.sampleRate);
    this.holdPhase = 0;

    this.schedulePhonemeGrains();
    this.schedulerTimer = window.setInterval(() => {
      this.schedulePhonemeGrains();
    }, SCHEDULER_INTERVAL_MS);
  }

  private playOneShot(buffer: AudioBuffer): void {
    const now = this.context.currentTime;
    const source = this.context.createBufferSource();
    source.buffer = buffer;

    const gain = this.context.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(1, now + 0.008);

    source.connect(gain);
    gain.connect(this.masterGain);

    this.activeOneShotSource = source;
    this.activeOneShotGain = gain;
    source.onended = () => {
      if (this.activeOneShotSource === source) {
        this.activeOneShotSource = null;
        this.activeOneShotGain = null;
      }
    };
    try {
      source.start(now);
    } catch {
      // Ignore.
    }
  }

  private fadeOutOneShot(fadeSec: number): void {
    if (!this.activeOneShotGain) return;
    const gain = this.activeOneShotGain;
    const source = this.activeOneShotSource;
    const now = this.context.currentTime;
    try {
      gain.gain.cancelScheduledValues(now);
      gain.gain.setValueAtTime(gain.gain.value, now);
      gain.gain.linearRampToValueAtTime(0.0001, now + fadeSec);
    } catch {
      // Ignore.
    }
    if (source) {
      try {
        source.stop(now + fadeSec + 0.015);
      } catch {
        // Ignore.
      }
    }
    this.activeOneShotGain = null;
    this.activeOneShotSource = null;
  }

  private stopCurrentGrainLoop(): void {
    if (this.schedulerTimer !== null) {
      window.clearInterval(this.schedulerTimer);
      this.schedulerTimer = null;
    }
    this.currentBuffer = null;
    this.currentSamples = null;
    this.currentIsContinuous = false;
  }

  private schedulePhonemeGrains(): void {
    if (
      this.isDisposed ||
      !this.currentBuffer ||
      !this.currentSamples ||
      !this.currentIsContinuous
    ) {
      return;
    }

    const buffer = this.currentBuffer;
    const samples = this.currentSamples;
    const sr = buffer.sampleRate;
    const now = this.context.currentTime;
    const idleMs = performance.now() - this.lastMoveMs;

    let level = 1;
    if (idleMs > IDLE_HOLD_SILENCE_MS) return;
    if (idleMs > IDLE_HOLD_SOFTEN_MS) {
      const t = (idleMs - IDLE_HOLD_SOFTEN_MS) / (IDLE_HOLD_SILENCE_MS - IDLE_HOLD_SOFTEN_MS);
      level = Math.max(0.001, 1 - t);
    }

    const hopSamples = Math.round(GRAIN_HOP_SEC * sr);
    const searchRadius = Math.round(WSOLA_SEARCH_RADIUS_SEC * sr);
    const maxOffsetSec = Math.max(0.02, buffer.duration - GRAIN_DURATION_SEC - 0.01);
    const coreStartSec = Math.min(maxOffsetSec, buffer.duration * 0.24);
    const coreEndSec = Math.max(coreStartSec + 0.02, Math.min(maxOffsetSec, buffer.duration * 0.68));
    const coreMidSec = (coreStartSec + coreEndSec) / 2;
    const coreHalfSpan = Math.max(0.008, (coreEndSec - coreStartSec) / 2);

    if (this.nextGrainCtxTime < now) {
      this.nextGrainCtxTime = now + 0.004;
    }

    while (this.nextGrainCtxTime < now + LOOKAHEAD_SEC) {
      const naturalNext = this.prevGrainReadSample + hopSamples;
      const naturalSec = naturalNext / sr;

      let targetSample: number;
      if (naturalSec < coreEndSec && this.holdPhase === 0) {
        // Play cleanly through the phoneme onset into its core first.
        targetSample = naturalNext;
      } else {
        this.holdPhase += 0.42;
        const desiredSec = coreMidSec + Math.sin(this.holdPhase) * coreHalfSpan * 0.75;
        targetSample = Math.round(desiredSec * sr);
      }

      const readSample = findBestWsolaOffset(
        samples,
        naturalNext,
        targetSample,
        hopSamples,
        searchRadius,
        Math.round(coreStartSec * sr),
        Math.round(maxOffsetSec * sr),
      );

      const offsetSec = Math.max(0, Math.min(buffer.duration - 0.015, readSample / sr));
      const grainDur = Math.min(GRAIN_DURATION_SEC, buffer.duration - offsetSec);

      if (grainDur > 0.012) {
        const source = this.context.createBufferSource();
        source.buffer = buffer;
        const gain = this.context.createGain();
        let curve: Float32Array<ArrayBuffer> = HANN_CURVE;
        if (level < 0.995) {
          curve = new Float32Array(new ArrayBuffer(HANN_CURVE.length * 4));
          for (let i = 0; i < HANN_CURVE.length; i++) {
            curve[i] = HANN_CURVE[i] * level;
          }
        }
        try {
          gain.gain.setValueAtTime(0, this.nextGrainCtxTime);
          gain.gain.setValueCurveAtTime(curve, this.nextGrainCtxTime, grainDur);
        } catch {
          gain.gain.setValueAtTime(level, this.nextGrainCtxTime);
        }
        source.connect(gain);
        gain.connect(this.masterGain);
        const rec: ActiveGrain = { source, gain };
        this.activeGrains.add(rec);
        source.onended = () => {
          this.activeGrains.delete(rec);
          try {
            gain.disconnect();
          } catch {
            // Ignore.
          }
        };
        try {
          source.start(this.nextGrainCtxTime, offsetSec, grainDur + 0.004);
        } catch {
          this.activeGrains.delete(rec);
        }
      }

      this.prevGrainReadSample = readSample;
      this.nextGrainCtxTime += GRAIN_HOP_SEC;
    }
  }
}
