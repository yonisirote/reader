import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent, RefObject } from 'react';
import { PHONEMES } from '../data/phonemes';
import {
  TILES,
  formatGrapheme,
  getTilePhoneme,
  type TileCategory,
} from '../data/tiles';
import {
  getSpelledWord,
  matchBuiltWord,
  type WordTileInstance,
} from '../engine/wordMatcher';
import {
  computeSoundGroups,
  findGroupForTileIndex,
  type SoundGroup,
} from '../engine/phonemeGroups';
import {
  createSlideState,
  finishSlide,
  startSlide,
  updateSlide,
  DEFAULT_REMOVE_PULL_DOWN_PX,
  DEFAULT_TAP_THRESHOLD_PX,
  type SlideState,
  type TileRect,
} from '../engine/slideBlend';
import {
  createSlideSession,
  playPhoneme,
  playSlowThenBlend,
  playStitchedBlend,
  playWord,
  preloadWordAudio,
  stopActiveSlideSession,
  type SlideAudioSession,
} from '../audio/audioEngine';
import { mapRailXToTileX } from '../audio/wordScrubber';

interface WordTrackProps {
  wordTiles: WordTileInstance[];
  trackRef: RefObject<HTMLElement | null>;
  isUppercase: boolean;
  showPictureHints: boolean;
  autoBlendOnSlide: boolean;
  dropInsertIndex: number | null;
  groupVariantOverrides: Record<string, number>;
  onRemoveTile: (instanceId: string) => void;
  onClearTiles: () => void;
  onCycleVariant: (instanceId: string) => void;
  onCycleGroupVariant: (
    groupKey: string,
    matchedTileId: string,
    currentVariantIndex: number,
  ) => void;
  onWordRead: (tiles: WordTileInstance[]) => void;
}

const CATEGORY_STYLE: Record<
  TileCategory,
  { bg: string; border: string; text: string; depth: string; shadow: string }
> = {
  vowel: {
    bg: '#FFF0F0',
    border: '#FF6B6B',
    text: '#D94848',
    depth: '#F7B4B4',
    shadow: 'rgba(255, 107, 107, 0.24)',
  },
  consonant: {
    bg: '#EFF6FF',
    border: '#3B82F6',
    text: '#2563EB',
    depth: '#B6D4FB',
    shadow: 'rgba(59, 130, 246, 0.22)',
  },
  digraph: {
    bg: '#ECFDF5',
    border: '#10B981',
    text: '#047857',
    depth: '#9EE7CA',
    shadow: 'rgba(16, 185, 129, 0.22)',
  },
  vowel_team: {
    bg: '#F5F3FF',
    border: '#8B5CF6',
    text: '#6D28D9',
    depth: '#CDBEF8',
    shadow: 'rgba(139, 92, 246, 0.22)',
  },
};

const SILENT_STYLE = {
  bg: '#F8FAFC',
  border: '#CBD5E1',
  text: '#94A3B8',
  depth: '#E2E8F0',
  shadow: 'rgba(148, 163, 184, 0.18)',
};

const HYSTERESIS_PX = 6;
const MAX_TILE_WIDTH_PX = 104;

export default function WordTrack({
  wordTiles,
  trackRef,
  isUppercase,
  showPictureHints,
  autoBlendOnSlide,
  dropInsertIndex,
  groupVariantOverrides,
  onRemoveTile,
  onClearTiles,
  onCycleVariant,
  onCycleGroupVariant,
  onWordRead,
}: WordTrackProps) {
  const [isSliding, setIsSliding] = useState(false);
  const [slideProgress, setSlideProgress] = useState(0);
  const [activeTileIndices, setActiveTileIndices] = useState<number[]>([]);
  const [feedback, setFeedback] = useState<{
    instanceIds: string[];
    key: number;
  } | null>(null);
  const [highlightedIndices, setHighlightedIndices] = useState<number[]>([]);
  const [wholeWordGlow, setWholeWordGlow] = useState(false);
  const [goldenKey, setGoldenKey] = useState(0);
  const [badge, setBadge] = useState<{ emoji: string; ariaLabel: string; key: number } | null>(
    null,
  );
  const [pullDown, setPullDown] = useState<{ index: number; deltaY: number } | null>(null);
  const [isReading, setIsReading] = useState(false);

  const soundGroups = useMemo(
    () => computeSoundGroups(wordTiles, groupVariantOverrides),
    [wordTiles, groupVariantOverrides],
  );
  const groupByTileIndex = useMemo(() => {
    const map: Array<SoundGroup | null> = wordTiles.map(() => null);
    for (const group of soundGroups) {
      for (const tileIndex of group.tileIndices) {
        if (tileIndex >= 0 && tileIndex < map.length) {
          map[tileIndex] = group;
        }
      }
    }
    return map;
  }, [wordTiles, soundGroups]);

  const slideStateRef = useRef<SlideState>(createSlideState());
  const slideSessionRef = useRef<SlideAudioSession | null>(null);
  const isRailSlideRef = useRef(false);
  const activePointerIdRef = useRef<number | null>(null);
  const tileElsRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const railRef = useRef<HTMLDivElement | null>(null);
  const readingRef = useRef(false);
  const blendTimeoutRef = useRef<number | null>(null);
  const feedbackCounterRef = useRef(0);
  const badgeCounterRef = useRef(0);
  const wordTilesRef = useRef(wordTiles);
  const soundGroupsRef = useRef(soundGroups);
  const groupVariantOverridesRef = useRef(groupVariantOverrides);
  const lastTriggeredGroupIndexRef = useRef<number | null>(null);

  wordTilesRef.current = wordTiles;
  soundGroupsRef.current = soundGroups;
  groupVariantOverridesRef.current = groupVariantOverrides;

  const stopSlideAudio = (fadeOutMs = 45) => {
    if (slideSessionRef.current) {
      slideSessionRef.current.stop(fadeOutMs);
      slideSessionRef.current = null;
    } else {
      stopActiveSlideSession(fadeOutMs);
    }
  };

  const clearPendingBlendTimeout = () => {
    if (blendTimeoutRef.current !== null) {
      window.clearTimeout(blendTimeoutRef.current);
      blendTimeoutRef.current = null;
    }
  };

  useEffect(() => {
    clearPendingBlendTimeout();
    stopSlideAudio(25);
    setBadge(null);
    lastTriggeredGroupIndexRef.current = null;
  }, [wordTiles]);

  // Preload canonical dictionary word audio as soon as tiles spell a known word
  // so sliding across it starts pitch-preserving real-word scrubbing with 0ms lag.
  useEffect(() => {
    if (wordTiles.length === 0) return;
    const { entry, matchesCanonicalPronunciation } = matchBuiltWord(
      wordTiles,
      groupVariantOverrides,
    );
    if (entry && matchesCanonicalPronunciation) {
      preloadWordAudio(entry.word, entry.audioPath);
    }
  }, [wordTiles, groupVariantOverrides]);

  useEffect(
    () => () => {
      clearPendingBlendTimeout();
      stopSlideAudio(20);
    },
    [],
  );

  const setTileEl = (instanceId: string, el: HTMLDivElement | null) => {
    if (el) {
      tileElsRef.current.set(instanceId, el);
    } else {
      tileElsRef.current.delete(instanceId);
    }
  };

  const measureTileRects = (): TileRect[] => {
    const tiles = wordTilesRef.current;
    return tiles.map((tile) => {
      const el = tileElsRef.current.get(tile.instanceId);
      if (!el) return { left: 0, right: 0, top: 0, bottom: 0 };
      const rect = el.getBoundingClientRect();
      return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
    });
  };

  const resolveEffectiveX = (
    clientX: number,
    fromRail: boolean,
    rects: TileRect[],
  ): number => {
    if (!fromRail) return clientX;
    const rail = railRef.current;
    if (!rail) return clientX;
    return mapRailXToTileX(clientX, rail.getBoundingClientRect(), rects);
  };

  const updateRailProgressFromX = (clientX: number) => {
    const rail = railRef.current;
    if (!rail) return;
    const rect = rail.getBoundingClientRect();
    if (rect.width <= 0) return;
    const progress = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    setSlideProgress(progress);
  };

  const triggerGoldenSweep = () => {
    setGoldenKey((prev) => prev + 1);
  };

  const triggerGroupVisualFeedback = (group: SoundGroup, highlight = true) => {
    const tiles = wordTilesRef.current;
    const instanceIds = group.tileIndices
      .map((idx) => tiles[idx]?.instanceId)
      .filter((id): id is string => Boolean(id));
    if (instanceIds.length === 0) return;
    feedbackCounterRef.current += 1;
    setFeedback({ instanceIds, key: feedbackCounterRef.current });
    if (highlight) setActiveTileIndices(group.tileIndices);
  };

  const triggerGroupFeedback = (group: SoundGroup, highlight = true) => {
    triggerGroupVisualFeedback(group, highlight);
    void playPhoneme(group.phonemeId).catch(() => {});
  };

  const triggerGroupForTileIndex = (
    tileIndex: number,
    highlight = true,
    force = false,
  ) => {
    const group = findGroupForTileIndex(soundGroupsRef.current, tileIndex);
    if (!group) return;
    if (!force && lastTriggeredGroupIndexRef.current === group.groupIndex) {
      if (highlight) setActiveTileIndices(group.tileIndices);
      return;
    }
    lastTriggeredGroupIndexRef.current = group.groupIndex;
    triggerGroupFeedback(group, highlight);
  };

  const driveContinuousSlide = (effectiveX: number, rects: TileRect[]) => {
    const tiles = wordTilesRef.current;
    const groups = soundGroupsRef.current;
    if (tiles.length === 0 || groups.length === 0) return;

    if (!slideSessionRef.current) {
      slideSessionRef.current = createSlideSession(
        tiles,
        groupVariantOverridesRef.current,
      );
    }

    const hit = slideSessionRef.current.update(effectiveX, groups, rects);
    if (!hit) return;

    const group = groups[hit.groupIndex];
    if (!group) return;
    setActiveTileIndices(group.tileIndices);
    if (hit.isNewGroup) {
      lastTriggeredGroupIndexRef.current = group.groupIndex;
      triggerGroupVisualFeedback(group, true);
    }
  };

  const completeBlendFromSlide = async () => {
    if (readingRef.current) return;
    const tiles = wordTilesRef.current;
    if (tiles.length === 0) return;

    readingRef.current = true;
    setIsReading(true);
    setBadge(null);
    triggerGoldenSweep();

    const overrides = groupVariantOverridesRef.current;
    const groups = computeSoundGroups(tiles, overrides);
    const { entry, matchesCanonicalPronunciation } = matchBuiltWord(tiles, overrides);
    const badgeEmoji = entry && matchesCanonicalPronunciation ? entry.emoji : '✨';
    const badgeAriaLabel =
      entry && matchesCanonicalPronunciation ? entry.word : getSpelledWord(tiles);

    try {
      if (entry && matchesCanonicalPronunciation) {
        await playWord(entry.word, entry.audioPath);
      } else {
        await playStitchedBlend(groups.map((group) => group.phonemeId));
      }
    } finally {
      readingRef.current = false;
      setIsReading(false);
      if (wordTilesRef.current === tiles) {
        badgeCounterRef.current += 1;
        setBadge({ emoji: badgeEmoji, ariaLabel: badgeAriaLabel, key: badgeCounterRef.current });
        onWordRead(tiles);
      }
    }
  };

  const handleSurfacePointerDown = (
    e: ReactPointerEvent<HTMLDivElement>,
    fromRail: boolean,
  ) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (activePointerIdRef.current !== null || readingRef.current) return;
    clearPendingBlendTimeout();
    stopSlideAudio(20);
    const tiles = wordTilesRef.current;
    if (tiles.length === 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('[data-tile-control="true"]')) return;

    const rects = measureTileRects();
    const effectiveX = resolveEffectiveX(e.clientX, fromRail, rects);
    let startTileIndex: number | null = null;

    if (!fromRail) {
      const tileEl = target?.closest<HTMLElement>('[data-word-tile]');
      if (tileEl) {
        const parsed = Number(tileEl.dataset.tileIndex);
        if (Number.isInteger(parsed) && parsed >= 0 && parsed < tiles.length) {
          startTileIndex = parsed;
        }
      }
    } else {
      for (let i = 0; i < rects.length; i++) {
        if (effectiveX >= rects[i].left && effectiveX <= rects[i].right) {
          startTileIndex = i;
          break;
        }
      }
      if (startTileIndex === null && rects.length > 0) {
        startTileIndex = effectiveX <= rects[0].left ? 0 : rects.length - 1;
      }
    }

    isRailSlideRef.current = fromRail;
    slideStateRef.current = startSlide(startTileIndex, effectiveX, e.clientY);
    activePointerIdRef.current = e.pointerId;
    lastTriggeredGroupIndexRef.current = null;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Pointer capture may not be available; pointer events still bubble normally.
    }
    setIsSliding(true);
    const startGroup =
      startTileIndex !== null
        ? findGroupForTileIndex(soundGroupsRef.current, startTileIndex)
        : null;
    setActiveTileIndices(
      startGroup
        ? startGroup.tileIndices
        : startTileIndex !== null
          ? [startTileIndex]
          : [],
    );
    updateRailProgressFromX(e.clientX);

    // On the dedicated Blending Rail there is no tap-or-pull-down ambiguity, so
    // start continuous scrubbing immediately when the child touches the rail.
    if (fromRail) {
      driveContinuousSlide(effectiveX, rects);
    }
  };

  const handleSurfacePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (activePointerIdRef.current !== e.pointerId) return;
    const state = slideStateRef.current;
    if (!state.isActive) return;
    const tiles = wordTilesRef.current;
    if (tiles.length === 0) return;

    const rects = measureTileRects();
    const fromRail = isRailSlideRef.current;
    const effectiveX = resolveEffectiveX(e.clientX, fromRail, rects);

    const { nextState, triggerTileIndex, isPullingDown } = updateSlide(state, {
      x: effectiveX,
      y: e.clientY,
      tileRects: rects,
      hysteresisPx: HYSTERESIS_PX,
      removePullDownPx: fromRail ? Number.POSITIVE_INFINITY : DEFAULT_REMOVE_PULL_DOWN_PX,
      tapThresholdPx: DEFAULT_TAP_THRESHOLD_PX,
    });
    slideStateRef.current = nextState;
    updateRailProgressFromX(e.clientX);

    if (nextState.hasMovedBeyondTap) {
      e.preventDefault();
    }

    if (isPullingDown) {
      stopSlideAudio(20);
      if (nextState.pullDownTileIndex !== null) {
        setPullDown({ index: nextState.pullDownTileIndex, deltaY: nextState.pullDownDeltaY });
      }
      return;
    }
    setPullDown(null);

    const verticalPullIntent =
      !fromRail &&
      nextState.startTileIndex !== null &&
      nextState.visitedOrder.length <= 1 &&
      e.clientY - nextState.startY > 24 &&
      e.clientY - nextState.startY > Math.abs(effectiveX - nextState.startX) * 1.2;

    if (verticalPullIntent) {
      stopSlideAudio(20);
      return;
    }

    const shouldScrub =
      fromRail ||
      slideSessionRef.current !== null ||
      nextState.hasMovedBeyondTap ||
      triggerTileIndex !== null;

    if (shouldScrub) {
      driveContinuousSlide(effectiveX, rects);
    } else if (nextState.currentTileIndex !== null) {
      const group = findGroupForTileIndex(
        soundGroupsRef.current,
        nextState.currentTileIndex,
      );
      setActiveTileIndices(
        group ? group.tileIndices : [nextState.currentTileIndex],
      );
    } else {
      setActiveTileIndices([]);
    }
  };

  const handleSurfacePointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (activePointerIdRef.current !== e.pointerId) return;
    activePointerIdRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // Already released.
    }

    const state = slideStateRef.current;
    const fromRail = isRailSlideRef.current;
    const tiles = wordTilesRef.current;
    const { completedFullBlend, shouldRemoveTileIndex, wasTap } = finishSlide(
      state,
      tiles.length,
    );
    slideStateRef.current = createSlideState();
    isRailSlideRef.current = false;
    lastTriggeredGroupIndexRef.current = null;
    stopSlideAudio(45);
    setIsSliding(false);
    setSlideProgress(0);
    setActiveTileIndices([]);
    setPullDown(null);

    if (shouldRemoveTileIndex !== null) {
      const tile = tiles[shouldRemoveTileIndex];
      if (tile) onRemoveTile(tile.instanceId);
      return;
    }

    if (wasTap && !fromRail) {
      if (state.startTileIndex !== null) {
        triggerGroupForTileIndex(state.startTileIndex, false, true);
      }
      return;
    }

    if (completedFullBlend && autoBlendOnSlide) {
      clearPendingBlendTimeout();
      const snapshotTiles = tiles;
      blendTimeoutRef.current = window.setTimeout(() => {
        blendTimeoutRef.current = null;
        if (wordTilesRef.current === snapshotTiles) {
          void completeBlendFromSlide();
        }
      }, 200);
    }
  };

  const handleSurfacePointerCancel = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (activePointerIdRef.current !== e.pointerId) return;
    activePointerIdRef.current = null;
    slideStateRef.current = createSlideState();
    isRailSlideRef.current = false;
    lastTriggeredGroupIndexRef.current = null;
    stopSlideAudio(30);
    setIsSliding(false);
    setSlideProgress(0);
    setActiveTileIndices([]);
    setPullDown(null);
  };

  const handleReadWord = async () => {
    const tiles = wordTilesRef.current;
    if (tiles.length === 0 || readingRef.current) return;
    clearPendingBlendTimeout();

    readingRef.current = true;
    setIsReading(true);
    setBadge(null);
    const overrides = groupVariantOverridesRef.current;
    try {
      await playSlowThenBlend(
        tiles,
        (indices) => setHighlightedIndices(indices),
        () => setWholeWordGlow(true),
        overrides,
      );
    } finally {
      readingRef.current = false;
      setIsReading(false);
      setHighlightedIndices([]);
      setWholeWordGlow(false);
    }

    if (wordTilesRef.current !== tiles) return;

    triggerGoldenSweep();
    const { entry, matchesCanonicalPronunciation } = matchBuiltWord(tiles, overrides);
    const badgeEmoji = entry && matchesCanonicalPronunciation ? entry.emoji : '✨';
    const badgeAriaLabel =
      entry && matchesCanonicalPronunciation ? entry.word : getSpelledWord(tiles);
    badgeCounterRef.current += 1;
    setBadge({ emoji: badgeEmoji, ariaLabel: badgeAriaLabel, key: badgeCounterRef.current });
    onWordRead(tiles);
  };

  const handleBackspace = () => {
    if (readingRef.current) return;
    const tiles = wordTilesRef.current;
    const last = tiles[tiles.length - 1];
    if (last) onRemoveTile(last.instanceId);
  };

  const handleClear = () => {
    if (readingRef.current) return;
    if (wordTilesRef.current.length === 0) return;
    onClearTiles();
  };

  const tileCount = wordTiles.length;
  const gapPx = tileCount >= 9 ? 4 : tileCount >= 7 ? 6 : 8;
  const slotWidthPx = 18;
  const hasDropSlot = dropInsertIndex !== null && tileCount > 0;
  const rowWidth =
    tileCount === 0
      ? 0
      : tileCount * MAX_TILE_WIDTH_PX +
        (tileCount - 1) * gapPx +
        (hasDropSlot ? slotWidthPx + gapPx : 0);

  const tileFontSize =
    tileCount <= 4
      ? 'clamp(1.75rem, 6vw, 3.35rem)'
      : tileCount <= 5
        ? 'clamp(1.5rem, 5vw, 2.75rem)'
        : tileCount <= 7
          ? 'clamp(1.1rem, 3.8vw, 2.1rem)'
          : 'clamp(0.72rem, 2.5vw, 1.4rem)';
  const cornerFontSize =
    tileCount <= 5 ? 'clamp(0.65rem, 2vw, 0.95rem)' : 'clamp(0.5rem, 1.4vw, 0.72rem)';
  const pillTextClass = tileCount <= 5 ? 'text-[10px] sm:text-xs' : 'text-[8px] sm:text-[10px]';
  const pillDotClass = tileCount <= 5 ? 'h-1.5 w-1.5' : 'h-1 w-1';

  const renderDropSlot = (key: string) => (
    <div
      key={key}
      aria-hidden="true"
      className="animate-pulse flex-none self-stretch rounded-full bg-[#FBBF24] shadow-[0_0_18px_rgba(251,191,36,0.95)]"
      style={{ width: slotWidthPx }}
    />
  );

  return (
    <section
      ref={trackRef}
      aria-label="Word building track"
      className={`shrink-0 rounded-[32px] border-2 border-white bg-gradient-to-b from-white/95 to-[#FFF8EE]/95 p-2.5 shadow-[0_8px_26px_rgba(180,120,60,0.12)] transition-shadow duration-150 sm:p-4 wide:p-3.5 ${
        dropInsertIndex !== null
          ? 'ring-4 ring-[#FBBF24] ring-offset-2 ring-offset-[#FFFBF2] shadow-[0_0_30px_rgba(251,191,36,0.55)]'
          : ''
      }`}
    >
      <div
        className="relative flex min-h-[112px] w-full touch-none select-none items-center justify-center rounded-[24px] px-1 py-2 sm:min-h-[132px] wide:min-h-[104px]"
        onPointerDown={(e) => handleSurfacePointerDown(e, false)}
        onPointerMove={handleSurfacePointerMove}
        onPointerUp={handleSurfacePointerUp}
        onPointerCancel={handleSurfacePointerCancel}
        onContextMenu={(e) => e.preventDefault()}
      >
        {tileCount === 0 ? (
          <div
            aria-hidden="true"
            className="pointer-events-none flex h-20 w-full max-w-[360px] items-center justify-center rounded-[24px] border-[3px] border-dashed border-[#D9BE9E] bg-white/60 shadow-[inset_0_2px_8px_rgba(180,120,60,0.09)] sm:h-24"
          >
            <span className="animate-hint-bounce flex h-11 w-11 items-center justify-center rounded-full bg-[#FFF4E5] text-3xl font-black leading-none text-[#C9A47E] shadow-sm sm:h-12 sm:w-12">
              +
            </span>
          </div>
        ) : (
          <div
            className="flex items-stretch justify-center"
            style={{
              width: `min(100%, ${rowWidth}px)`,
              gap: gapPx,
              transition: 'width 140ms ease',
            }}
          >
            {wordTiles.map((tile, index) => {
              const tileDef = TILES[tile.tileId];
              if (!tileDef) return null;
              const group = groupByTileIndex[index] ?? null;
              const phoneme = group
                ? PHONEMES[group.phonemeId]
                : getTilePhoneme(tile.tileId, tile.variantIndex);
              const baseStyle = CATEGORY_STYLE[tileDef.category];
              const isSilent = Boolean(phoneme.isSilent);
              const style = isSilent ? SILENT_STYLE : baseStyle;
              const grapheme = formatGrapheme(tileDef.grapheme, isUppercase);
              const isMulti = tileDef.phonemeIds.length > 1;
              const isPairGroup = Boolean(group && group.tileIndices.length === 2);
              const isPairFirst = Boolean(
                isPairGroup && group && group.tileIndices[0] === index,
              );
              const matchedDef =
                group?.matchedTileId !== undefined
                  ? TILES[group.matchedTileId]
                  : undefined;
              const showTileVariantPill = isMulti && !isPairGroup;
              const pairHasVariantPill = Boolean(
                isPairGroup && matchedDef && matchedDef.phonemeIds.length > 1,
              );
              const activeVariantIndex = group
                ? group.variantIndex
                : tile.variantIndex;
              const isFeedback = Boolean(
                feedback?.instanceIds.includes(tile.instanceId),
              );
              const isActive = activeTileIndices.includes(index);
              const isHighlighted = highlightedIndices.includes(index);
              const isPulling = pullDown?.index === index;
              const pullDelta = isPulling ? Math.min(pullDown.deltaY, 64) : 0;
              const showCornerHint = showPictureHints || isSilent;
              const cornerEmoji = isSilent ? '🤫' : phoneme.emoji;

              return (
                <Fragment key={tile.instanceId}>
                  {hasDropSlot && dropInsertIndex === index && renderDropSlot(`slot-${index}`)}
                  <div
                    ref={(el) => {
                      setTileEl(tile.instanceId, el);
                    }}
                    data-word-tile="true"
                    data-tile-index={index}
                    className="relative"
                    style={{
                      flex: '1 1 0',
                      minWidth: 0,
                      maxWidth: MAX_TILE_WIDTH_PX,
                      transform: isPulling ? `translateY(${pullDelta}px)` : undefined,
                      opacity: isPulling ? Math.max(0.35, 1 - pullDelta / 90) : 1,
                      transition: isSliding || isPulling ? 'none' : 'transform 150ms ease, opacity 150ms ease',
                      zIndex: isPairFirst
                        ? 23
                        : isHighlighted || isActive
                          ? 12
                          : undefined,
                    }}
                  >
                    <div
                      key={isFeedback ? `pop-${feedback?.key ?? ''}` : 'tile-face'}
                      className={`relative flex aspect-[1/1.06] w-full select-none items-center justify-center rounded-[22px] border-[3px] font-black leading-none ${
                        isFeedback ? 'animate-tile-pop' : ''
                      } ${isHighlighted ? 'ring-4 ring-[#FBBF24] ring-offset-2' : ''} ${
                        isActive ? 'scale-[1.04]' : ''
                      } ${wholeWordGlow ? 'animate-word-glow' : ''}`}
                      style={{
                        background: style.bg,
                        borderColor: style.border,
                        borderStyle: isSilent ? 'dashed' : 'solid',
                        color: style.text,
                        boxShadow: isSilent
                          ? `0 4px 0 ${style.depth}`
                          : `0 5px 0 ${style.depth}, 0 8px 16px ${style.shadow}`,
                        ['--tile-depth' as string]: style.depth,
                        opacity: isSilent ? 0.82 : undefined,
                        paddingBottom:
                          isMulti || pairHasVariantPill ? '12%' : undefined,
                      }}
                    >
                      {showCornerHint && (
                        <span
                          aria-hidden="true"
                          className="pointer-events-none absolute left-1 top-1 leading-none opacity-90"
                          style={{ fontSize: cornerFontSize }}
                        >
                          {cornerEmoji}
                        </span>
                      )}

                      <span
                        aria-hidden="true"
                        className="pointer-events-none px-0.5"
                        style={{
                          fontSize: tileFontSize,
                          letterSpacing: grapheme.length > 1 ? '-0.03em' : undefined,
                        }}
                      >
                        {grapheme}
                      </span>

                      {isSilent && (
                        <span
                          aria-hidden="true"
                          className="pointer-events-none absolute right-1 top-0.5 text-[10px] opacity-80"
                        >
                          🤫
                        </span>
                      )}

                      {showTileVariantPill && (
                        <button
                          type="button"
                          data-tile-control="true"
                          aria-label={`${grapheme}: ${phoneme.label}. Tap to change sound.`}
                          onPointerDown={(e) => {
                            e.stopPropagation();
                          }}
                          onClick={(e) => {
                            e.stopPropagation();
                            onCycleVariant(tile.instanceId);
                          }}
                          className={`absolute bottom-0.5 left-1/2 z-20 flex -translate-x-1/2 items-center gap-0.5 rounded-full border border-black/5 bg-white/95 px-1 py-[1px] font-black leading-none shadow-sm active:scale-95 ${pillTextClass}`}
                          style={{
                            color: style.text,
                            maxWidth: 'calc(100% - 4px)',
                            touchAction: 'manipulation',
                          }}
                        >
                          {tileDef.phonemeIds.map((_, variantIdx) => (
                            <span
                              key={variantIdx}
                              aria-hidden="true"
                              className={`${pillDotClass} shrink-0 rounded-full ${
                                variantIdx === activeVariantIndex
                                  ? 'bg-current'
                                  : 'border border-current bg-transparent opacity-50'
                              }`}
                            />
                          ))}
                          {tileCount <= 8 && (
                            <span aria-hidden="true" className="leading-none">
                              {phoneme.emoji}
                            </span>
                          )}
                        </button>
                      )}

                      <button
                        type="button"
                        data-tile-control="true"
                        aria-label={`Remove ${grapheme}`}
                        onPointerDown={(e) => {
                          e.stopPropagation();
                        }}
                        onClick={(e) => {
                          e.stopPropagation();
                          onRemoveTile(tile.instanceId);
                        }}
                        className="absolute -right-1.5 -top-1.5 z-30 flex h-5 w-5 items-center justify-center rounded-full border-2 border-[#E2D6C6] bg-white text-[10px] font-black leading-none text-[#8A7A6C] shadow-sm active:scale-90 sm:h-6 sm:w-6 sm:text-xs"
                        style={{ touchAction: 'manipulation' }}
                      >
                        ×
                      </button>

                      {isFeedback && (
                        <span
                          key={`ring-${feedback?.key ?? ''}`}
                          aria-hidden="true"
                          className="animate-sound-wave pointer-events-none absolute inset-0 rounded-[20px] border-4 border-[#FBBF24]"
                        />
                      )}

                      {goldenKey > 0 && (
                        <span
                          aria-hidden="true"
                          className="pointer-events-none absolute inset-0 overflow-hidden rounded-[19px]"
                        >
                          <span
                            key={`golden-${goldenKey}`}
                            className="animate-golden-sweep absolute inset-y-0 left-0 w-2/3 bg-gradient-to-r from-transparent via-[#FDE68A] to-transparent opacity-90"
                            style={{ animationDelay: `${index * 55}ms` }}
                          />
                        </span>
                      )}
                    </div>

                    {isPairFirst && group && (
                      <>
                        <span
                          aria-hidden="true"
                          className="pointer-events-none absolute z-[24] rounded-full border-2 border-white bg-gradient-to-r from-[#FDE68A] via-[#FBBF24] to-[#F59E0B] shadow-[0_2px_8px_rgba(217,119,6,0.45)]"
                          style={{
                            left: `calc(100% + ${gapPx / 2}px)`,
                            top: '50%',
                            width: Math.max(18, gapPx + 16),
                            height: 8,
                            transform: 'translate(-50%, -50%)',
                          }}
                        />
                        {pairHasVariantPill && matchedDef && (
                          <button
                            type="button"
                            data-tile-control="true"
                            aria-label={`${formatGrapheme(
                              matchedDef.grapheme,
                              isUppercase,
                            )}: ${phoneme.label}. Tap to change sound.`}
                            onPointerDown={(e) => {
                              e.stopPropagation();
                            }}
                            onClick={(e) => {
                              e.stopPropagation();
                              onCycleGroupVariant(
                                group.groupKey,
                                matchedDef.id,
                                group.variantIndex,
                              );
                            }}
                            className={`absolute z-[26] flex -translate-x-1/2 items-center gap-0.5 rounded-full border-2 border-[#FDE68A] bg-white/95 px-1.5 py-[2px] font-black leading-none shadow-[0_2px_6px_rgba(217,119,6,0.25)] active:scale-95 ${pillTextClass}`}
                            style={{
                              left: `calc(100% + ${gapPx / 2}px)`,
                              bottom: '2px',
                              color: '#B45309',
                              maxWidth: 'calc(200% - 4px)',
                              touchAction: 'manipulation',
                            }}
                          >
                            {matchedDef.phonemeIds.map((_, variantIdx) => (
                              <span
                                key={variantIdx}
                                aria-hidden="true"
                                className={`${pillDotClass} shrink-0 rounded-full ${
                                  variantIdx === group.variantIndex
                                    ? 'bg-current'
                                    : 'border border-current bg-transparent opacity-50'
                                }`}
                              />
                            ))}
                            {tileCount <= 8 && (
                              <span aria-hidden="true" className="leading-none">
                                {phoneme.emoji}
                              </span>
                            )}
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </Fragment>
              );
            })}
            {hasDropSlot && dropInsertIndex === tileCount && renderDropSlot('slot-end')}
          </div>
        )}
      </div>

      {/* Blending Rail */}
      <div className="mt-1.5 px-0.5">
        <div
          ref={railRef}
          aria-label="Slide across to read the word"
          className="relative flex h-14 w-full touch-none select-none items-center justify-center rounded-full border-[3px] border-[#FFE0B2] bg-gradient-to-r from-[#FFF7E6] via-[#FFFDF7] to-[#EAF5FF] px-9 shadow-[inset_0_3px_8px_rgba(180,120,60,0.16)] sm:h-16"
          onPointerDown={(e) => handleSurfacePointerDown(e, true)}
          onPointerMove={handleSurfacePointerMove}
          onPointerUp={handleSurfacePointerUp}
          onPointerCancel={handleSurfacePointerCancel}
          onContextMenu={(e) => e.preventDefault()}
        >
          <div className="pointer-events-none absolute inset-y-1.5 left-1.5 right-1.5 overflow-hidden rounded-full bg-white/60">
            <div
              className={`h-full rounded-full bg-gradient-to-r from-[#FFD166] via-[#FF9F68] to-[#FF6B6B] ${
                isSliding ? '' : 'transition-[width] duration-200'
              }`}
              style={{
                width: `${slideProgress * 100}%`,
                opacity: slideProgress > 0.005 ? 0.8 : 0,
              }}
            />
          </div>

          <span
            aria-hidden="true"
            className="pointer-events-none relative z-10 flex w-full items-center justify-around px-3 text-xl font-black leading-none text-[#D4B28C]/80 sm:text-2xl"
          >
            {[0, 1, 2, 3, 4].map((chevron) => (
              <span key={chevron} style={{ opacity: 0.45 + chevron * 0.12 }}>
                ›
              </span>
            ))}
          </span>

          <div
            className={`pointer-events-none absolute top-1/2 z-20 ${
              isSliding ? '' : 'transition-[left] duration-200'
            }`}
            style={{
              left: `calc(22px + (100% - 44px) * ${slideProgress})`,
              transform: 'translate(-50%, -50%)',
            }}
          >
            <span
              aria-hidden="true"
              className={`flex h-9 w-9 items-center justify-center rounded-full border-[3px] border-white bg-gradient-to-br from-[#FFD166] to-[#FF9F68] text-base shadow-[0_4px_0_#D97706,0_6px_12px_rgba(217,119,6,0.35)] sm:h-11 sm:w-11 sm:text-lg ${
                isSliding
                  ? 'scale-110'
                  : tileCount >= 2
                    ? 'animate-slide-nudge'
                    : 'animate-hint-bounce'
              }`}
            >
              ⭐
            </span>
          </div>
        </div>
      </div>

      {/* Joyful blend badge */}
      <div className="mt-1.5 flex min-h-[40px] items-center justify-center" aria-live="polite">
        {badge && (
          <div
            key={badge.key}
            aria-label={badge.ariaLabel}
            className="animate-pop-in inline-flex items-center justify-center rounded-full border-2 border-[#FDE68A] bg-gradient-to-r from-[#FFFBEB] to-[#FEF3C7] px-4 py-1 text-2xl leading-none shadow-[0_3px_0_#FCD34D] sm:text-3xl"
          >
            <span aria-hidden="true">{badge.emoji}</span>
          </div>
        )}
      </div>

      {/* Action buttons */}
      <div className="mt-1.5 flex flex-wrap items-center justify-center gap-2">
        <button
          type="button"
          onClick={() => void handleReadWord()}
          disabled={tileCount === 0 || isReading}
          aria-label="Read Word"
          title="Read Word"
          className={`btn-3d inline-flex min-w-[84px] flex-1 items-center justify-center rounded-2xl border-2 border-[#6EE7B7] bg-[#10B981] px-4 py-2.5 text-xl font-black text-white sm:flex-none sm:text-2xl ${
            isReading ? 'animate-pulse' : ''
          }`}
          style={{ ['--btn-depth' as string]: '#047857' }}
        >
          <span aria-hidden="true">🔊</span>
        </button>
        <button
          type="button"
          onClick={handleBackspace}
          disabled={tileCount === 0 || isReading}
          aria-label="Backspace: remove last tile"
          title="Backspace"
          className="btn-3d rounded-2xl border-2 border-[#FCD9B8] bg-[#FFF8EE] px-3.5 py-2.5 text-xl font-extrabold text-[#A16207] sm:text-2xl"
          style={{ ['--btn-depth' as string]: '#E8B98A' }}
        >
          <span aria-hidden="true">⌫</span>
        </button>
        <button
          type="button"
          onClick={handleClear}
          disabled={tileCount === 0 || isReading}
          aria-label="Clear all tiles"
          title="Clear"
          className="btn-3d rounded-2xl border-2 border-[#FCA5A5] bg-[#FEF2F2] px-3.5 py-2.5 text-xl font-extrabold text-[#B91C1C] sm:text-2xl"
          style={{ ['--btn-depth' as string]: '#F87171' }}
        >
          <span aria-hidden="true">🗑️</span>
        </button>
      </div>
    </section>
  );
}
