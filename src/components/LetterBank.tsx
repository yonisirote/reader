import { useEffect, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import {
  TILES,
  formatGrapheme,
  getTilePhoneme,
  getTilesByTab,
  type BankTab,
  type TileCategory,
  type TileDef,
} from '../data/tiles';

interface LetterBankProps {
  activeTab: BankTab;
  onTabChange: (tab: BankTab) => void;
  isUppercase: boolean;
  showPictureHints: boolean;
  tapAddsToWord: boolean;
  lastTappedTile: { tileId: string; variantIndex: number } | null;
  pulseTab: { tab: BankTab; key: number } | null;
  onTileTap: (tileId: string) => void;
  onAddLastTapped: () => void;
  onDragStart: (tileId: string, variantIndex: number, x: number, y: number) => void;
  onDragMove: (x: number, y: number) => void;
  onDragEnd: (x: number, y: number) => void;
  onDragCancel: () => void;
}

const TABS: { id: BankTab; label: string; hint: string }[] = [
  { id: 'alphabet', label: 'A–Z', hint: 'Letters' },
  { id: 'digraphs', label: 'SH · TH', hint: 'Digraphs' },
  { id: 'vowel_teams', label: 'EA · OO', hint: 'Vowel Teams' },
];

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

const DRAG_THRESHOLD_PX = 14;

const GRID_COLS_BY_TAB: Record<BankTab, string> = {
  // 26 tiles → 7 + 7 + 7 + 5 (4 rows)
  alphabet: 'grid-cols-6 sm:grid-cols-8 md:grid-cols-9 lg:grid-cols-10 wide:grid-cols-7',
  // 8 tiles → 4 + 4 (2 rows)
  digraphs: 'grid-cols-4 sm:grid-cols-4 wide:grid-cols-4',
  // 16 tiles → 4 + 4 + 4 + 4 (4 rows)
  vowel_teams: 'grid-cols-4 sm:grid-cols-6 wide:grid-cols-4',
};

// In side-by-side wide mode, tile height must be capped by viewport height so
// all rows always fit inside 100dvh (e.g. 1280x720 laptop or wider screens).
const TILE_HEIGHT_BY_TAB: Record<BankTab, string> = {
  alphabet: 'wide:aspect-auto wide:h-[clamp(60px,11.5vh,92px)]',
  digraphs: 'wide:aspect-auto wide:h-[clamp(76px,16vh,118px)]',
  vowel_teams: 'wide:aspect-auto wide:h-[clamp(60px,11.5vh,92px)]',
};

interface ActivePointerDrag {
  pointerId: number;
  tileId: string;
  variantIndex: number;
  startX: number;
  startY: number;
  dragging: boolean;
}

export default function LetterBank({
  activeTab,
  onTabChange,
  isUppercase,
  showPictureHints,
  tapAddsToWord,
  lastTappedTile,
  pulseTab,
  onTileTap,
  onAddLastTapped,
  onDragStart,
  onDragMove,
  onDragEnd,
  onDragCancel,
}: LetterBankProps) {
  const activeDragRef = useRef<ActivePointerDrag | null>(null);
  const [draggingTileId, setDraggingTileId] = useState<string | null>(null);
  const [pulseActive, setPulseActive] = useState(false);

  useEffect(() => {
    if (!pulseTab) return;
    setPulseActive(true);
    const timer = window.setTimeout(() => setPulseActive(false), 1700);
    return () => window.clearTimeout(timer);
  }, [pulseTab]);

  const tiles = getTilesByTab(activeTab);

  const lastTileDef = lastTappedTile ? TILES[lastTappedTile.tileId] : null;
  const lastPhoneme =
    lastTappedTile && lastTileDef
      ? getTilePhoneme(lastTappedTile.tileId, lastTappedTile.variantIndex)
      : null;
  const lastGrapheme = lastTileDef ? formatGrapheme(lastTileDef.grapheme, isUppercase) : '';
  const lastSoundCount = lastTileDef?.phonemeIds.length ?? 0;
  const moreSounds = Math.max(0, lastSoundCount - 1);

  const handleTilePointerDown = (
    e: ReactPointerEvent<HTMLButtonElement>,
    tile: TileDef,
  ) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (activeDragRef.current) return;
    const variantIndex = lastTappedTile?.tileId === tile.id ? lastTappedTile.variantIndex : 0;
    activeDragRef.current = {
      pointerId: e.pointerId,
      tileId: tile.id,
      variantIndex,
      startX: e.clientX,
      startY: e.clientY,
      dragging: false,
    };
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Pointer capture can fail on older browsers; dragging still works in most cases.
    }
  };

  const handleTilePointerMove = (e: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = activeDragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    const distance = Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY);
    if (!drag.dragging && distance > DRAG_THRESHOLD_PX) {
      drag.dragging = true;
      setDraggingTileId(drag.tileId);
      onDragStart(drag.tileId, drag.variantIndex, e.clientX, e.clientY);
    }
    if (drag.dragging) {
      e.preventDefault();
      onDragMove(e.clientX, e.clientY);
    }
  };

  const finishPointerInteraction = (e: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = activeDragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    activeDragRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // Already released.
    }
    if (drag.dragging) {
      setDraggingTileId(null);
      onDragEnd(e.clientX, e.clientY);
    } else {
      onTileTap(drag.tileId);
    }
  };

  const handleTilePointerCancel = (e: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = activeDragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    activeDragRef.current = null;
    setDraggingTileId(null);
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // Already released.
    }
    if (drag.dragging) onDragCancel();
  };

  return (
    <section
      aria-label="Sound letter bank"
      className="flex shrink-0 flex-col gap-2 rounded-[30px] border-2 border-white bg-white/80 p-2.5 shadow-[0_8px_24px_rgba(180,120,60,0.12)] sm:gap-2.5 sm:p-3.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div
          role="tablist"
          aria-label="Letter bank tabs"
          className="flex items-center gap-1 rounded-full bg-[#FFF4E5] p-1 shadow-inner"
        >
          {TABS.map((tab) => {
            const active = tab.id === activeTab;
            const isPulsing = pulseActive && pulseTab?.tab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => onTabChange(tab.id)}
                className={`relative whitespace-nowrap rounded-full px-3 py-1.5 text-xs font-extrabold transition sm:px-4 sm:text-sm ${
                  active
                    ? 'bg-[#FF9F1C] text-white shadow-[0_3px_0_#D97706]'
                    : 'text-[#9A6B4C] hover:bg-white/70'
                }`}
              >
                {tab.label}
                {isPulsing && (
                  <span
                    key={`${pulseTab?.key ?? 0}-${tab.id}`}
                    aria-hidden="true"
                    className="animate-tab-pulse pointer-events-none absolute inset-0 rounded-full border-4 border-[#FBBF24] shadow-[0_0_18px_rgba(251,191,36,0.95)]"
                  />
                )}
              </button>
            );
          })}
        </div>
        <p className="hidden text-xs font-bold text-[#A89A8C] sm:block">
          {tapAddsToWord
            ? 'Tap a letter to hear it and add it to your word ✨'
            : 'Tap to hear · drag to build a word ✨'}
        </p>
      </div>

      {/* Sound Feedback Banner */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border-2 border-[#FFE4C4] bg-[#FFF8EE] px-3 py-2">
        {lastPhoneme && lastTileDef ? (
          <div className="min-w-0 flex-1">
            <p className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-sm font-extrabold leading-tight text-[#3F3D56] sm:text-base">
              <span
                className="inline-flex min-w-8 items-center justify-center rounded-lg border-2 px-1.5 py-0.5 text-sm font-black"
                style={{
                  background: CATEGORY_STYLE[lastTileDef.category].bg,
                  borderColor: CATEGORY_STYLE[lastTileDef.category].border,
                  color: CATEGORY_STYLE[lastTileDef.category].text,
                }}
              >
                {lastGrapheme}
              </span>
              <span>
                · {lastPhoneme.label} {lastPhoneme.ipa} as in {lastPhoneme.exampleWord}{' '}
                {lastPhoneme.emoji}
              </span>
            </p>
            {moreSounds > 0 && (
              <p className="mt-0.5 text-xs font-bold text-[#9A6B4C]">
                (Tap again for {moreSounds} more sound{moreSounds === 1 ? '' : 's'}!)
              </p>
            )}
          </div>
        ) : (
          <p className="flex-1 text-sm font-bold leading-tight text-[#9A6B4C] sm:text-base">
            👆 Tap a letter to hear its sound — or drag it to build a word!
          </p>
        )}

        {lastTappedTile && lastTileDef && lastPhoneme && (
          <button
            type="button"
            onClick={onAddLastTapped}
            className="btn-3d shrink-0 rounded-2xl border-2 border-[#6EE7B7] bg-[#10B981] px-3 py-2 text-sm font-black text-white"
            style={{ ['--btn-depth' as string]: '#047857' }}
          >
            + Add [{lastGrapheme}]
          </button>
        )}
      </div>

      {/* Letter tiles */}
      <div
        className={`grid gap-1.5 sm:gap-2 wide:gap-2 ${GRID_COLS_BY_TAB[activeTab]}`}
      >
        {tiles.map((tile) => {
          const isSelected = lastTappedTile?.tileId === tile.id;
          const variantIndex =
            lastTappedTile && lastTappedTile.tileId === tile.id
              ? lastTappedTile.variantIndex
              : 0;
          const style = CATEGORY_STYLE[tile.category];
          const currentPhoneme = getTilePhoneme(tile.id, variantIndex);
          const isMulti = tile.phonemeIds.length > 1;
          const isDragging = draggingTileId === tile.id;
          const grapheme = formatGrapheme(tile.grapheme, isUppercase);
          const isLong = grapheme.length > 1;
          return (
            <button
              key={tile.id}
              type="button"
              aria-label={`${grapheme}. ${currentPhoneme.label} ${currentPhoneme.ipa} as in ${currentPhoneme.exampleWord}.${
                isMulti ? ' Tap again to hear another sound.' : ''
              }`}
              aria-pressed={isSelected}
              onPointerDown={(e) => handleTilePointerDown(e, tile)}
              onPointerMove={handleTilePointerMove}
              onPointerUp={finishPointerInteraction}
              onPointerCancel={handleTilePointerCancel}
              onContextMenu={(e) => e.preventDefault()}
              className={`tile-3d relative flex aspect-[1/1.06] w-full touch-none select-none items-center justify-center rounded-2xl border-[3px] font-black leading-none transition-opacity ${
                TILE_HEIGHT_BY_TAB[activeTab]
              } ${isDragging ? 'opacity-35' : ''} ${
                isSelected ? 'z-10 ring-4 ring-[#FBBF24] ring-offset-1' : ''
              }`}
              style={{
                background: style.bg,
                borderColor: style.border,
                color: style.text,
                boxShadow: `0 5px 0 ${style.depth}, 0 7px 12px ${style.shadow}`,
              }}
            >
              {showPictureHints && (
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute left-1 top-1 text-[clamp(0.6rem,2vw,0.95rem)] leading-none opacity-90 wide:text-[clamp(0.55rem,1.8vh,0.9rem)]"
                >
                  {currentPhoneme.emoji}
                </span>
              )}
              <span
                aria-hidden="true"
                className={
                  isLong
                    ? 'text-[clamp(1rem,3.8vw,1.9rem)] tracking-tight wide:text-[clamp(0.9rem,2.6vh,1.8rem)]'
                    : 'text-[clamp(1.35rem,5vw,2.35rem)] wide:text-[clamp(1.15rem,3.2vh,2.3rem)]'
                }
              >
                {grapheme}
              </span>
              {isMulti && (
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute bottom-1 left-1/2 flex -translate-x-1/2 items-center gap-1"
                >
                  {tile.phonemeIds.map((_, index) => (
                    <span
                      key={index}
                      className={`h-1.5 w-1.5 rounded-full ${
                        index === variantIndex
                          ? 'bg-current opacity-90'
                          : 'border border-current bg-transparent opacity-40'
                      }`}
                    />
                  ))}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </section>
  );
}
