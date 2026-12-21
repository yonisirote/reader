import { useEffect, useMemo, useRef, useState } from 'react';
import Header from './components/Header';
import WordTrack from './components/WordTrack';
import LetterBank from './components/LetterBank';
import BuildWordChallenge from './components/BuildWordChallenge';
import ConfettiBurst from './components/ConfettiBurst';
import ParentStudio, { type SoundSlideSettings } from './components/ParentStudio';
import {
  TILES,
  formatGrapheme,
  getTilePhoneme,
  type BankTab,
  type TileCategory,
} from './data/tiles';
import { getChallengeWords, type ChallengeLevel } from './data/words';
import {
  cycleVariantIndex,
  matchesChallengeTarget,
  type WordTileInstance,
} from './engine/wordMatcher';
import { computeSoundGroups } from './engine/phonemeGroups';
import {
  unlock,
  playPhoneme,
  playPopSfx,
  playSuccessFanfare,
  playWhooshSfx,
} from './audio/audioEngine';

const SETTINGS_STORAGE_KEY = 'soundslide_settings_v1';
const STARS_STORAGE_KEY = 'soundslide_stars_v1';

const DEFAULT_SETTINGS: SoundSlideSettings = {
  autoBlendOnSlide: true,
  tapAddsToWord: false,
  showPictureHints: true,
  isUppercase: true,
};

function loadSettings(): SoundSlideSettings {
  if (typeof window === 'undefined') return DEFAULT_SETTINGS;
  try {
    const raw = window.localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<SoundSlideSettings> | null;
    if (!parsed || typeof parsed !== 'object') return DEFAULT_SETTINGS;
    return {
      autoBlendOnSlide:
        typeof parsed.autoBlendOnSlide === 'boolean'
          ? parsed.autoBlendOnSlide
          : DEFAULT_SETTINGS.autoBlendOnSlide,
      tapAddsToWord:
        typeof parsed.tapAddsToWord === 'boolean'
          ? parsed.tapAddsToWord
          : DEFAULT_SETTINGS.tapAddsToWord,
      showPictureHints:
        typeof parsed.showPictureHints === 'boolean'
          ? parsed.showPictureHints
          : DEFAULT_SETTINGS.showPictureHints,
      isUppercase:
        typeof parsed.isUppercase === 'boolean'
          ? parsed.isUppercase
          : DEFAULT_SETTINGS.isUppercase,
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

function loadStars(): number {
  if (typeof window === 'undefined') return 0;
  try {
    const raw = window.localStorage.getItem(STARS_STORAGE_KEY);
    if (!raw) return 0;
    const parsed = Number.parseInt(raw, 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  } catch {
    return 0;
  }
}

interface DragState {
  tileId: string;
  variantIndex: number;
  x: number;
  y: number;
}

const GHOST_CATEGORY_STYLE: Record<
  TileCategory,
  { bg: string; border: string; text: string; depth: string }
> = {
  vowel: { bg: '#FFF0F0', border: '#FF6B6B', text: '#D94848', depth: '#F7B4B4' },
  consonant: { bg: '#EFF6FF', border: '#3B82F6', text: '#2563EB', depth: '#B6D4FB' },
  digraph: { bg: '#ECFDF5', border: '#10B981', text: '#047857', depth: '#9EE7CA' },
  vowel_team: { bg: '#F5F3FF', border: '#8B5CF6', text: '#6D28D9', depth: '#CDBEF8' },
};

function playTileSound(tileId: string, variantIndex: number): void {
  try {
    const phoneme = getTilePhoneme(tileId, variantIndex);
    void playPhoneme(phoneme.id);
  } catch {
    // Ignore invalid tile.
  }
}

export default function App() {
  const [settings, setSettings] = useState<SoundSlideSettings>(loadSettings);
  const [mode, setMode] = useState<'free' | 'challenge'>('free');
  const [activeTab, setActiveTab] = useState<BankTab>('alphabet');
  const [wordTiles, setWordTiles] = useState<WordTileInstance[]>([]);
  const [groupVariantOverrides, setGroupVariantOverrides] = useState<
    Record<string, number>
  >({});
  const [lastTappedTile, setLastTappedTile] = useState<{
    tileId: string;
    variantIndex: number;
  } | null>(null);
  const [isParentOpen, setIsParentOpen] = useState(false);
  const [parentUnlocked, setParentUnlocked] = useState(false);
  const [stars, setStars] = useState<number>(loadStars);
  const [challengeLevel, setChallengeLevel] = useState<ChallengeLevel>(1);
  const [challengeWordIndex, setChallengeWordIndex] = useState(0);
  const [challengeSolved, setChallengeSolvedState] = useState(false);
  const challengeSolvedRef = useRef(false);
  const [confettiTrigger, setConfettiTrigger] = useState(0);
  const [pulseTab, setPulseTab] = useState<{ tab: BankTab; key: number } | null>(null);
  const [drag, setDrag] = useState<DragState | null>(null);
  const [dropInsertIndex, setDropInsertIndex] = useState<number | null>(null);

  const wordTrackRef = useRef<HTMLElement | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const instanceCounterRef = useRef(0);
  const pulseKeyRef = useRef(0);

  const setChallengeSolved = (value: boolean) => {
    challengeSolvedRef.current = value;
    setChallengeSolvedState(value);
  };

  useEffect(() => {
    try {
      window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
    } catch {
      // Storage may be unavailable (private mode); settings still work for this session.
    }
  }, [settings]);

  useEffect(() => {
    try {
      window.localStorage.setItem(STARS_STORAGE_KEY, String(stars));
    } catch {
      // Ignore storage failures.
    }
  }, [stars]);

  const levelWords = useMemo(() => getChallengeWords(challengeLevel), [challengeLevel]);
  const safeWordIndex = levelWords.length > 0 ? challengeWordIndex % levelWords.length : 0;
  const targetWord = levelWords[safeWordIndex] ?? null;

  useEffect(() => {
    if (!challengeSolved || !targetWord) return;
    if (!matchesChallengeTarget(wordTiles, targetWord)) {
      setChallengeSolved(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wordTiles, challengeSolved, targetWord]);

  useEffect(() => {
    setGroupVariantOverrides((prev) => {
      const keys = Object.keys(prev);
      if (keys.length === 0) return prev;
      if (wordTiles.length === 0) return {};
      const validKeys = new Set(
        computeSoundGroups(wordTiles).map((group) => group.groupKey),
      );
      const next: Record<string, number> = {};
      let changed = false;
      for (const key of keys) {
        if (validKeys.has(key)) {
          next[key] = prev[key];
        } else {
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [wordTiles]);

  const createInstanceId = (): string => {
    instanceCounterRef.current += 1;
    return `tile-${Date.now().toString(36)}-${instanceCounterRef.current}`;
  };

  const updateSettings = (partial: Partial<SoundSlideSettings>) => {
    setSettings((prev) => ({ ...prev, ...partial }));
  };

  const applyDrag = (next: DragState | null) => {
    dragRef.current = next;
    setDrag(next);
  };

  const computeDropIndex = (clientX: number, clientY: number): number | null => {
    const track = wordTrackRef.current;
    if (!track) return null;
    const rect = track.getBoundingClientRect();
    const padding = 60;
    if (
      clientX < rect.left - padding ||
      clientX > rect.right + padding ||
      clientY < rect.top - padding ||
      clientY > rect.bottom + padding
    ) {
      return null;
    }
    const tileEls = Array.from(
      track.querySelectorAll<HTMLElement>('[data-word-tile="true"]'),
    );
    if (tileEls.length === 0) return 0;
    for (let i = 0; i < tileEls.length; i++) {
      const r = tileEls[i].getBoundingClientRect();
      if (clientX < r.left + r.width / 2) return i;
    }
    return tileEls.length;
  };

  const addTileToWord = (tileId: string, variantIndex: number) => {
    const instance: WordTileInstance = {
      instanceId: createInstanceId(),
      tileId,
      variantIndex,
    };
    setWordTiles((prev) => [...prev, instance]);
    playPopSfx();
    playTileSound(tileId, variantIndex);
  };

  const handleBankTileTap = (tileId: string) => {
    const tileDef = TILES[tileId];
    if (!tileDef) return;
    const isSame = lastTappedTile?.tileId === tileId;
    let nextVariant = 0;
    if (isSame && tileDef.phonemeIds.length > 1) {
      nextVariant = cycleVariantIndex(tileId, lastTappedTile.variantIndex);
    } else if (isSame) {
      nextVariant = lastTappedTile.variantIndex;
    }
    setLastTappedTile({ tileId, variantIndex: nextVariant });
    if (settings.tapAddsToWord) {
      addTileToWord(tileId, nextVariant);
    } else {
      playTileSound(tileId, nextVariant);
    }
  };

  const handleAddLastTapped = () => {
    if (!lastTappedTile) return;
    addTileToWord(lastTappedTile.tileId, lastTappedTile.variantIndex);
  };

  const handleDragStart = (
    tileId: string,
    variantIndex: number,
    x: number,
    y: number,
  ) => {
    if (!TILES[tileId]) return;
    applyDrag({ tileId, variantIndex, x, y });
    setDropInsertIndex(computeDropIndex(x, y));
    setLastTappedTile({ tileId, variantIndex });
  };

  const handleDragMove = (x: number, y: number) => {
    const current = dragRef.current;
    if (!current) return;
    applyDrag({ ...current, x, y });
    setDropInsertIndex(computeDropIndex(x, y));
  };

  const handleDragEnd = (x: number, y: number) => {
    const current = dragRef.current;
    if (!current) return;
    const insertionIndex = computeDropIndex(x, y);
    applyDrag(null);
    setDropInsertIndex(null);
    if (insertionIndex === null) return;
    const instance: WordTileInstance = {
      instanceId: createInstanceId(),
      tileId: current.tileId,
      variantIndex: current.variantIndex,
    };
    setWordTiles((prev) => {
      const clamped = Math.max(0, Math.min(insertionIndex, prev.length));
      const next = [...prev];
      next.splice(clamped, 0, instance);
      return next;
    });
    playPopSfx();
    playTileSound(current.tileId, current.variantIndex);
  };

  const handleDragCancel = () => {
    applyDrag(null);
    setDropInsertIndex(null);
  };

  const handleRemoveTile = (instanceId: string) => {
    setWordTiles((prev) => prev.filter((tile) => tile.instanceId !== instanceId));
    playWhooshSfx();
  };

  const handleClearTiles = () => {
    setWordTiles([]);
    setGroupVariantOverrides({});
    playWhooshSfx();
  };

  const handleCycleVariant = (instanceId: string) => {
    const tile = wordTiles.find((t) => t.instanceId === instanceId);
    if (!tile) return;
    const nextVariant = cycleVariantIndex(tile.tileId, tile.variantIndex);
    setWordTiles((prev) =>
      prev.map((t) =>
        t.instanceId === instanceId ? { ...t, variantIndex: nextVariant } : t,
      ),
    );
    setLastTappedTile({ tileId: tile.tileId, variantIndex: nextVariant });
    playTileSound(tile.tileId, nextVariant);
  };

  const handleCycleGroupVariant = (
    groupKey: string,
    matchedTileId: string,
    currentVariantIndex: number,
  ) => {
    const tileDef = TILES[matchedTileId];
    if (!tileDef) return;
    const count = tileDef.phonemeIds.length;
    if (count <= 0) return;
    const normalized = ((currentVariantIndex % count) + count) % count;
    const nextVariant = (normalized + 1) % count;
    setGroupVariantOverrides((prev) => ({ ...prev, [groupKey]: nextVariant }));
    playTileSound(matchedTileId, nextVariant);
  };

  const handleWordRead = (readTiles: WordTileInstance[]) => {
    if (mode !== 'challenge' || !targetWord) return;
    if (!matchesChallengeTarget(readTiles, targetWord)) return;
    if (challengeSolvedRef.current) return;
    setChallengeSolved(true);
    setStars((prev) => prev + 1);
    setConfettiTrigger((prev) => prev + 1);
    playSuccessFanfare();
  };

  const handleModeChange = (nextMode: 'free' | 'challenge') => {
    if (nextMode === mode) return;
    setMode(nextMode);
    setChallengeSolved(false);
    setPulseTab(null);
  };

  const handleLevelChange = (level: ChallengeLevel) => {
    setChallengeLevel(level);
    setChallengeWordIndex(0);
    setChallengeSolved(false);
    setWordTiles([]);
    setGroupVariantOverrides({});
    setLastTappedTile(null);
    setPulseTab(null);
  };

  const handleNextWord = () => {
    if (levelWords.length === 0) return;
    setChallengeSolved(false);
    setWordTiles([]);
    setGroupVariantOverrides({});
    setLastTappedTile(null);
    setPulseTab(null);
    setChallengeWordIndex((prev) => (prev + 1) % levelWords.length);
  };

  const handlePulseTab = (tab: BankTab) => {
    pulseKeyRef.current += 1;
    setPulseTab({ tab, key: pulseKeyRef.current });
  };

  const ghostDef = drag ? TILES[drag.tileId] : null;
  const ghostPhoneme =
    drag && ghostDef ? getTilePhoneme(drag.tileId, drag.variantIndex) : null;

  return (
    <div
      className="relative flex min-h-dvh w-full flex-col overflow-x-hidden bg-[#FFFBF2] text-[#2B2A3B] wide:h-dvh wide:overflow-hidden"
      onPointerDownCapture={() => unlock()}
    >
      {/* Soft playful background decoration */}
      <div aria-hidden="true" className="pointer-events-none fixed inset-0 overflow-hidden">
        <div className="absolute -left-24 -top-24 h-72 w-72 rounded-full bg-[#FFE4C4] opacity-50 blur-2xl" />
        <div className="absolute -right-24 top-40 h-80 w-80 rounded-full bg-[#DBEAFE] opacity-50 blur-2xl" />
        <div className="absolute -bottom-28 left-1/3 h-80 w-80 rounded-full bg-[#EDE9FE] opacity-45 blur-2xl" />
      </div>

      <div className="relative z-10 flex min-h-dvh w-full flex-col wide:h-dvh wide:overflow-hidden">
        <Header
          mode={mode}
          onModeChange={handleModeChange}
          isUppercase={settings.isUppercase}
          onToggleCase={() => updateSettings({ isUppercase: !settings.isUppercase })}
          onOpenParent={() => setIsParentOpen(true)}
        />

        <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-2.5 px-2.5 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:gap-3 sm:px-4 wide:grid wide:min-h-0 wide:max-w-[1440px] wide:grid-cols-[minmax(0,1fr)_minmax(0,1.08fr)] wide:items-stretch wide:gap-4 wide:overflow-hidden">
          <div className="flex flex-col wide:min-h-0 wide:overflow-y-auto wide:px-1 wide:py-1">
            <div className="flex flex-col gap-2.5 wide:my-auto">
              {mode === 'challenge' && targetWord && (
                <BuildWordChallenge
                  level={challengeLevel}
                  onLevelChange={handleLevelChange}
                  targetWord={targetWord}
                  wordTiles={wordTiles}
                  challengeSolved={challengeSolved}
                  stars={stars}
                  isUppercase={settings.isUppercase}
                  onNextWord={handleNextWord}
                  onPulseTab={handlePulseTab}
                />
              )}

              <WordTrack
                wordTiles={wordTiles}
                trackRef={wordTrackRef}
                isUppercase={settings.isUppercase}
                showPictureHints={settings.showPictureHints}
                autoBlendOnSlide={settings.autoBlendOnSlide}
                dropInsertIndex={dropInsertIndex}
                groupVariantOverrides={groupVariantOverrides}
                onRemoveTile={handleRemoveTile}
                onClearTiles={handleClearTiles}
                onCycleVariant={handleCycleVariant}
                onCycleGroupVariant={handleCycleGroupVariant}
                onWordRead={handleWordRead}
              />
            </div>
          </div>

          <div className="wide:flex wide:min-h-0 wide:flex-col wide:overflow-y-auto wide:px-1 wide:py-1">
            <div className="wide:my-auto">
              <LetterBank
                activeTab={activeTab}
                onTabChange={setActiveTab}
                isUppercase={settings.isUppercase}
                showPictureHints={settings.showPictureHints}
                tapAddsToWord={settings.tapAddsToWord}
                lastTappedTile={lastTappedTile}
                pulseTab={pulseTab}
                onTileTap={handleBankTileTap}
                onAddLastTapped={handleAddLastTapped}
                onDragStart={handleDragStart}
                onDragMove={handleDragMove}
                onDragEnd={handleDragEnd}
                onDragCancel={handleDragCancel}
              />
            </div>
          </div>
        </main>
      </div>

      <ConfettiBurst trigger={confettiTrigger} />

      {/* Floating drag ghost tile */}
      {drag && ghostDef && (
        <div
          aria-hidden="true"
          className="pointer-events-none fixed z-50 flex h-[78px] w-[78px] items-center justify-center rounded-[24px] border-[4px] font-black leading-none shadow-2xl"
          style={{
            left: drag.x,
            top: drag.y,
            transform: 'translate(-50%, -60%) scale(1.08) rotate(-4deg)',
            background: GHOST_CATEGORY_STYLE[ghostDef.category].bg,
            borderColor: GHOST_CATEGORY_STYLE[ghostDef.category].border,
            color: GHOST_CATEGORY_STYLE[ghostDef.category].text,
            boxShadow: `0 8px 0 ${GHOST_CATEGORY_STYLE[ghostDef.category].depth}, 0 18px 32px rgba(43, 42, 59, 0.28)`,
          }}
        >
          <span className="text-4xl">
            {formatGrapheme(ghostDef.grapheme, settings.isUppercase)}
          </span>
          {ghostPhoneme && (
            <span
              className="absolute right-1.5 top-1 text-base leading-none"
              aria-hidden="true"
            >
              {ghostPhoneme.isSilent ? '🤫' : ghostPhoneme.emoji}
            </span>
          )}
        </div>
      )}

      {isParentOpen && (
        <ParentStudio
          onClose={() => setIsParentOpen(false)}
          unlocked={parentUnlocked}
          onUnlock={() => setParentUnlocked(true)}
          settings={settings}
          onSettingsChange={updateSettings}
        />
      )}
    </div>
  );
}
