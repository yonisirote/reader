import { describe, expect, it } from 'vitest';
import {
  buildGroupSpans,
  buildSeamlessLoopSamples,
  locatePointerInSpans,
  mapRailXToTileX,
  type WordSegment,
} from '../audio/wordScrubber';
import { PHONEMES } from '../data/phonemes';
import { WORD_ALIGNMENTS } from '../data/wordAlignments';
import { WORD_LIST } from '../data/words';
import { computeSoundGroups } from '../engine/phonemeGroups';
import type { TileRect } from '../engine/slideBlend';
import type { WordTileInstance } from '../engine/wordMatcher';

let nextTileId = 0;
function makeTiles(tileIds: string[]): WordTileInstance[] {
  return tileIds.map((tileId) => {
    nextTileId += 1;
    return {
      instanceId: `ws-tile-${nextTileId}`,
      tileId,
      variantIndex: 0,
    };
  });
}

function makeTileRects(
  count: number,
  options: { startLeft?: number; width?: number; gap?: number } = {},
): TileRect[] {
  const startLeft = options.startLeft ?? 100;
  const width = options.width ?? 80;
  const gap = options.gap ?? 12;
  const rects: TileRect[] = [];
  for (let i = 0; i < count; i++) {
    const left = startLeft + i * (width + gap);
    rects.push({
      left,
      right: left + width,
      top: 0,
      bottom: 96,
    });
  }
  return rects;
}

function normalizedCorrelation(
  samples: Float32Array,
  startA: number,
  startB: number,
  length: number,
): number {
  let dot = 0;
  let energyA = 0;
  let energyB = 0;
  for (let i = 0; i < length; i++) {
    const a = samples[startA + i];
    const b = samples[startB + i];
    dot += a * b;
    energyA += a * a;
    energyB += b * b;
  }
  if (energyA === 0 || energyB === 0) return 0;
  return dot / Math.sqrt(energyA * energyB);
}

describe('WORD_ALIGNMENTS coverage against WORD_LIST', () => {
  it('covers all 208 words in WORD_LIST', () => {
    expect(WORD_LIST).toHaveLength(208);
    for (const entry of WORD_LIST) {
      expect(
        WORD_ALIGNMENTS[entry.word],
        `Missing WORD_ALIGNMENTS entry for "${entry.word}"`,
      ).toBeDefined();
    }
  });

  it('matches entry.canonicalPhonemes.length for all 208 words', () => {
    for (const entry of WORD_LIST) {
      const segments = WORD_ALIGNMENTS[entry.word];
      expect(
        segments.length,
        `Segment count mismatch for "${entry.word}"`,
      ).toBe(entry.canonicalPhonemes.length);
    }
  });

  it('has strictly monotonic segments within [0, 1.2s] for every word', () => {
    for (const entry of WORD_LIST) {
      const segments = WORD_ALIGNMENTS[entry.word];
      expect(segments.length).toBeGreaterThan(0);

      for (let i = 0; i < segments.length; i++) {
        const [start, end] = segments[i];
        expect(Number.isFinite(start)).toBe(true);
        expect(Number.isFinite(end)).toBe(true);
        expect(start, `${entry.word}[${i}].start`).toBeGreaterThanOrEqual(0);
        expect(end, `${entry.word}[${i}].end`).toBeLessThanOrEqual(1.2);
        expect(start, `${entry.word}[${i}] start < end`).toBeLessThan(end);
        if (i > 0) {
          const prevEnd = segments[i - 1][1];
          expect(
            start,
            `${entry.word}[${i}] start >= prev.end`,
          ).toBeGreaterThanOrEqual(prevEnd);
        }
      }
    }
  });

  it('matches spoken (non-silent_e) computeSoundGroups count for all 208 words', () => {
    for (const entry of WORD_LIST) {
      const tiles = makeTiles(entry.hintTiles);
      const groups = computeSoundGroups(tiles);
      const spokenGroups = groups.filter(
        (g) => !PHONEMES[g.phonemeId]?.isSilent,
      );
      expect(
        spokenGroups.length,
        `Spoken group count mismatch for "${entry.word}" (${entry.hintTiles.join('-')})`,
      ).toBe(WORD_ALIGNMENTS[entry.word].length);
    }
  });
});

describe('buildGroupSpans', () => {
  it('builds spans for single-letter CVC word "dog"', () => {
    const tiles = makeTiles(['d', 'o', 'g']);
    const groups = computeSoundGroups(tiles);
    const rects = makeTileRects(tiles.length, { startLeft: 50, width: 80, gap: 10 });
    const segments = WORD_ALIGNMENTS.dog;

    const spans = buildGroupSpans(groups, rects, segments);

    expect(spans).toHaveLength(3);
    expect(spans.map((s) => s.phonemeId)).toEqual(['d', 'o_short', 'g']);
    expect(spans.map((s) => s.isContinuous)).toEqual([false, true, false]);
    expect(spans.map((s) => s.isSilent)).toEqual([false, false, false]);
    expect(spans[0]).toMatchObject({
      groupIndex: 0,
      leftPx: 50,
      rightPx: 130,
      segment: segments[0],
    });
    expect(spans[1]).toMatchObject({
      groupIndex: 1,
      leftPx: 140,
      rightPx: 220,
      segment: segments[1],
    });
    expect(spans[2]).toMatchObject({
      groupIndex: 2,
      leftPx: 230,
      rightPx: 310,
      segment: segments[2],
    });
  });

  it('builds spans for digraph "ship" (both digraph tile and merged s+h tiles)', () => {
    const digraphTiles = makeTiles(['sh', 'i', 'p']);
    const digraphGroups = computeSoundGroups(digraphTiles);
    const digraphRects = makeTileRects(3, { startLeft: 0, width: 90, gap: 10 });
    const digraphSpans = buildGroupSpans(
      digraphGroups,
      digraphRects,
      WORD_ALIGNMENTS.ship,
    );

    expect(digraphSpans).toHaveLength(3);
    expect(digraphSpans.map((s) => s.phonemeId)).toEqual(['sh', 'i_short', 'p']);
    expect(digraphSpans.map((s) => s.isContinuous)).toEqual([true, true, false]);
    expect(digraphSpans.map((s) => s.segment)).toEqual([...WORD_ALIGNMENTS.ship]);

    // When spelled with individual 's' + 'h' tiles, the merged group spans both tile rects.
    const splitTiles = makeTiles(['s', 'h', 'i', 'p']);
    const splitGroups = computeSoundGroups(splitTiles);
    const splitRects = makeTileRects(4, { startLeft: 20, width: 70, gap: 12 });
    const splitSpans = buildGroupSpans(
      splitGroups,
      splitRects,
      WORD_ALIGNMENTS.ship,
    );

    expect(splitSpans).toHaveLength(3);
    expect(splitSpans[0]).toMatchObject({
      phonemeId: 'sh',
      isContinuous: true,
      leftPx: splitRects[0].left,
      rightPx: splitRects[1].right,
      segment: WORD_ALIGNMENTS.ship[0],
    });
    expect(splitSpans[1]).toMatchObject({
      phonemeId: 'i_short',
      leftPx: splitRects[2].left,
      rightPx: splitRects[2].right,
      segment: WORD_ALIGNMENTS.ship[1],
    });
    expect(splitSpans[2]).toMatchObject({
      phonemeId: 'p',
      leftPx: splitRects[3].left,
      rightPx: splitRects[3].right,
      segment: WORD_ALIGNMENTS.ship[2],
    });
  });

  it('builds spans for double consonant "bell"', () => {
    const tiles = makeTiles(['b', 'e', 'l', 'l']);
    const groups = computeSoundGroups(tiles);
    const rects = makeTileRects(4, { startLeft: 10, width: 60, gap: 8 });
    const segments = WORD_ALIGNMENTS.bell;

    const spans = buildGroupSpans(groups, rects, segments);

    expect(spans).toHaveLength(3);
    expect(spans.map((s) => s.phonemeId)).toEqual(['b', 'e_short', 'l']);
    expect(spans.map((s) => s.isContinuous)).toEqual([false, true, true]);
    expect(spans[2]).toMatchObject({
      groupIndex: 2,
      leftPx: rects[2].left,
      rightPx: rects[3].right,
      segment: segments[2],
    });
  });

  it('skips silent_e in spoken segment alignment for magic-E word "cake"', () => {
    const tiles = makeTiles(['c', 'a', 'k', 'e']);
    const groups = computeSoundGroups(tiles);
    const rects = makeTileRects(4, { startLeft: 0, width: 80, gap: 16 });
    const segments = WORD_ALIGNMENTS.cake;

    const spans = buildGroupSpans(groups, rects, segments);

    expect(spans).toHaveLength(4);
    expect(spans.map((s) => s.phonemeId)).toEqual([
      'k',
      'a_long',
      'k',
      'silent_e',
    ]);
    expect(spans[0].segment).toEqual(segments[0]);
    expect(spans[1].segment).toEqual(segments[1]);
    expect(spans[2].segment).toEqual(segments[2]);
    expect(spans[3]).toMatchObject({
      groupIndex: 3,
      phonemeId: 'silent_e',
      isSilent: true,
      isContinuous: false,
      leftPx: rects[3].left,
      rightPx: rects[3].right,
      segment: null,
    });
  });

  it('falls back to segment: null when segments are omitted or count mismatches', () => {
    const tiles = makeTiles(['c', 'a', 'k', 'e']);
    const groups = computeSoundGroups(tiles);
    const rects = makeTileRects(4);

    const omitted = buildGroupSpans(groups, rects);
    expect(omitted.every((s) => s.segment === null)).toBe(true);

    const nullSegments = buildGroupSpans(groups, rects, null);
    expect(nullSegments.every((s) => s.segment === null)).toBe(true);

    const tooFew = buildGroupSpans(groups, rects, [
      [0.05, 0.16],
      [0.16, 0.36],
    ]);
    expect(tooFew.every((s) => s.segment === null)).toBe(true);

    const tooMany = buildGroupSpans(groups, rects, [
      [0.05, 0.16],
      [0.16, 0.36],
      [0.36, 0.55],
      [0.55, 0.65],
    ]);
    expect(tooMany.every((s) => s.segment === null)).toBe(true);
  });
});

describe('mapRailXToTileX', () => {
  const tileRects = makeTileRects(3, { startLeft: 100, width: 80, gap: 20 });
  // firstLeft = 100, lastRight = 100 + 2*100 + 80 = 380, wordSpan = 280, midpoint = 240
  const railRect = { left: 40, width: 444 }; // default knobInsetPx = 22 -> usable [62, 462], width = 400

  it('maps left knob inset, midpoint, and right knob inset onto word span', () => {
    expect(mapRailXToTileX(40 + 22, railRect, tileRects)).toBe(100);
    expect(mapRailXToTileX(40 + 444 / 2, railRect, tileRects)).toBeCloseTo(240, 6);
    expect(mapRailXToTileX(40 + 444 - 22, railRect, tileRects)).toBe(380);
    expect(mapRailXToTileX(62 + 100, railRect, tileRects)).toBeCloseTo(170, 6);
  });

  it('clamps out-of-bounds rail coordinates to [firstLeft, lastRight]', () => {
    expect(mapRailXToTileX(40, railRect, tileRects)).toBe(100);
    expect(mapRailXToTileX(-500, railRect, tileRects)).toBe(100);
    expect(mapRailXToTileX(40 + 444, railRect, tileRects)).toBe(380);
    expect(mapRailXToTileX(2000, railRect, tileRects)).toBe(380);
  });

  it('supports custom knobInsetPx and guards degenerate inputs', () => {
    expect(mapRailXToTileX(40, railRect, tileRects, 0)).toBe(100);
    expect(mapRailXToTileX(40 + 444, railRect, tileRects, 0)).toBe(380);
    expect(mapRailXToTileX(123, railRect, [])).toBe(123);
    expect(mapRailXToTileX(123, { left: 0, width: 0 }, tileRects)).toBe(123);
  });
});

describe('locatePointerInSpans', () => {
  const seg0: WordSegment = [0.05, 0.15];
  const seg1: WordSegment = [0.15, 0.45];
  const seg2: WordSegment = [0.45, 0.65];

  const tiles = makeTiles(['d', 'o', 'g']);
  const groups = computeSoundGroups(tiles);
  // Span 0: [100, 180], Gap: (180, 200) midpoint 190, Span 1: [200, 280], Gap: (280, 300) midpoint 290, Span 2: [300, 380]
  const rects = makeTileRects(3, { startLeft: 100, width: 80, gap: 20 });
  const spans = buildGroupSpans(groups, rects, [seg0, seg1, seg2]);

  it('returns null when spans is empty', () => {
    expect(locatePointerInSpans(150, [])).toBeNull();
  });

  it('handles exact tile interior and linearly interpolates audioTimeSec', () => {
    const start = locatePointerInSpans(100, spans);
    expect(start).toMatchObject({
      groupIndex: 0,
      progressInGroup: 0,
      audioTimeSec: 0.05,
    });

    const quarter = locatePointerInSpans(220, spans);
    expect(quarter?.groupIndex).toBe(1);
    expect(quarter?.progressInGroup).toBeCloseTo(0.25, 6);
    expect(quarter?.audioTimeSec).toBeCloseTo(0.15 + 0.3 * 0.25, 6);

    const mid = locatePointerInSpans(240, spans);
    expect(mid?.groupIndex).toBe(1);
    expect(mid?.progressInGroup).toBeCloseTo(0.5, 6);
    expect(mid?.audioTimeSec).toBeCloseTo(0.3, 6);

    const threeQuarter = locatePointerInSpans(360, spans);
    expect(threeQuarter?.groupIndex).toBe(2);
    expect(threeQuarter?.progressInGroup).toBeCloseTo(0.75, 6);
    expect(threeQuarter?.audioTimeSec).toBeCloseTo(0.45 + 0.2 * 0.75, 6);
  });

  it('bridges inter-tile gaps at the exact midpoint', () => {
    // Gap between span 0 (right=180) and span 1 (left=200), midpoint = 190
    const beforeMid = locatePointerInSpans(186, spans);
    expect(beforeMid).toMatchObject({
      groupIndex: 0,
      progressInGroup: 1,
      audioTimeSec: seg0[1],
    });

    const atMid = locatePointerInSpans(190, spans);
    expect(atMid).toMatchObject({
      groupIndex: 0,
      progressInGroup: 1,
      audioTimeSec: seg0[1],
    });

    const afterMid = locatePointerInSpans(190.5, spans);
    expect(afterMid).toMatchObject({
      groupIndex: 1,
      progressInGroup: 0,
      audioTimeSec: seg1[0],
    });
  });

  it('clamps coordinates outside the first and last spans', () => {
    const leftClamped = locatePointerInSpans(10, spans);
    expect(leftClamped).toMatchObject({
      groupIndex: 0,
      progressInGroup: 0,
      audioTimeSec: seg0[0],
    });

    const rightClamped = locatePointerInSpans(999, spans);
    expect(rightClamped).toMatchObject({
      groupIndex: 2,
      progressInGroup: 1,
      audioTimeSec: seg2[1],
    });
  });

  it('returns audioTimeSec: null when spans have no aligned segments', () => {
    const unaligned = buildGroupSpans(groups, rects, null);
    const loc = locatePointerInSpans(240, unaligned);
    expect(loc?.groupIndex).toBe(1);
    expect(loc?.progressInGroup).toBeCloseTo(0.5, 6);
    expect(loc?.audioTimeSec).toBeNull();
  });
});

describe('buildSeamlessLoopSamples', () => {
  it('builds a pitch-locked zero-seam loop for a voiced periodic vowel with decaying amplitude', () => {
    const sampleRate = 24000;
    const period = 100; // 240 Hz
    const totalSamples = Math.round(0.3 * sampleRate);
    const samples = new Float32Array(totalSamples);
    for (let i = 0; i < totalSamples; i++) {
      const env = 0.8 - 0.35 * (i / totalSamples);
      const phase = (2 * Math.PI * i) / period;
      samples[i] = env * (0.7 * Math.sin(phase) + 0.3 * Math.sin(2 * phase + 0.4));
    }

    const res = buildSeamlessLoopSamples(samples, sampleRate, 0.02, 0.28, false);
    expect(res.isLoopable).toBe(true);
    expect(res.loopStartSample).toBeGreaterThan(0);
    expect(res.loopEndSample).toBe(res.samples.length);

    const loop = res.samples.subarray(res.loopStartSample, res.loopEndSample);
    expect(loop.length).toBeGreaterThanOrEqual(period * 2);

    // Loop length locks closely to an integer multiple of the pitch period
    const remainder = loop.length % period;
    const distToMultiple = Math.min(remainder, period - remainder);
    expect(distToMultiple).toBeLessThanOrEqual(2);

    // Repeating the loop back-to-back keeps near-1.0 periodic correlation
    const doubled = new Float32Array(loop.length * 2);
    doubled.set(loop, 0);
    doubled.set(loop, loop.length);
    const wrapCorr = normalizedCorrelation(
      doubled,
      loop.length - period,
      loop.length,
      period,
    );
    expect(wrapCorr).toBeGreaterThan(0.98);

    // Seam transition from loop[last] -> loop[0] has no click
    let maxAdjDiff = 0;
    for (let i = 1; i < loop.length; i++) {
      const d = Math.abs(loop[i] - loop[i - 1]);
      if (d > maxAdjDiff) maxAdjDiff = d;
    }
    const seamDiff = Math.abs(loop[0] - loop[loop.length - 1]);
    expect(seamDiff).toBeLessThanOrEqual(maxAdjDiff * 1.25);
  });

  it('builds an equal-power crossfaded loop for unvoiced fricatives', () => {
    const sampleRate = 24000;
    const totalSamples = Math.round(0.2 * sampleRate);
    const samples = new Float32Array(totalSamples);
    let seed = 12345;
    for (let i = 0; i < totalSamples; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      samples[i] = ((seed / 0xffffffff) * 2 - 1) * 0.4;
    }

    const res = buildSeamlessLoopSamples(samples, sampleRate, 0.01, 0.19, true);
    expect(res.isLoopable).toBe(true);
    expect(res.loopEndSample - res.loopStartSample).toBeGreaterThan(400);
    for (let i = 0; i < res.samples.length; i++) {
      expect(Number.isFinite(res.samples[i])).toBe(true);
    }
  });

  it('falls back safely on very short or out-of-range segments', () => {
    const sampleRate = 24000;
    const samples = new Float32Array(400).fill(0.2);
    const shortRes = buildSeamlessLoopSamples(samples, sampleRate, 0, 0.01, false);
    expect(shortRes.isLoopable).toBe(false);
    expect(shortRes.samples.length).toBeGreaterThan(0);

    const emptyRes = buildSeamlessLoopSamples(samples, sampleRate, 5, 6, false);
    expect(emptyRes.isLoopable).toBe(false);
    expect(emptyRes.samples.length).toBe(0);
  });
});
