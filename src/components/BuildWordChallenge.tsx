import { useEffect, useMemo, useState } from 'react';
import { TILES, formatGrapheme, type BankTab } from '../data/tiles';
import type { ChallengeLevel, WordEntry } from '../data/words';
import { matchesChallengeTarget, type WordTileInstance } from '../engine/wordMatcher';
import { playWord } from '../audio/audioEngine';

interface BuildWordChallengeProps {
  level: ChallengeLevel;
  onLevelChange: (level: ChallengeLevel) => void;
  targetWord: WordEntry;
  wordTiles: WordTileInstance[];
  challengeSolved: boolean;
  stars: number;
  isUppercase: boolean;
  onNextWord: () => void;
  onPulseTab: (tab: BankTab) => void;
}

const LEVEL_OPTIONS: { level: ChallengeLevel; stars: string; ariaLabel: string }[] = [
  { level: 1, stars: '⭐', ariaLabel: 'Level 1: Easy' },
  { level: 2, stars: '⭐⭐', ariaLabel: 'Level 2: Digraphs' },
  { level: 3, stars: '⭐⭐⭐', ariaLabel: 'Level 3: Vowel Teams' },
];

export default function BuildWordChallenge({
  level,
  onLevelChange,
  targetWord,
  wordTiles,
  challengeSolved,
  stars,
  isUppercase,
  onNextWord,
  onPulseTab,
}: BuildWordChallengeProps) {
  const [hintStep, setHintStep] = useState(0);

  useEffect(() => {
    setHintStep(0);
  }, [targetWord.word, level]);

  const matchesTarget = matchesChallengeTarget(wordTiles, targetWord);

  const nextRequiredIndex = useMemo(() => {
    if (matchesTarget) return -1;
    for (let i = 0; i < targetWord.hintTiles.length; i++) {
      if (wordTiles[i]?.tileId !== targetWord.hintTiles[i]) {
        return i;
      }
    }
    return -1;
  }, [matchesTarget, targetWord, wordTiles]);

  const nextRequiredTileId =
    nextRequiredIndex >= 0 ? targetWord.hintTiles[nextRequiredIndex] : null;
  const nextTileDef = nextRequiredTileId ? TILES[nextRequiredTileId] : undefined;
  const nextTab = nextTileDef?.tab ?? null;
  const nextGrapheme = nextRequiredTileId
    ? formatGrapheme(nextTileDef?.grapheme ?? nextRequiredTileId, isUppercase)
    : null;
  const hasExtraTiles = !matchesTarget && wordTiles.length > targetWord.hintTiles.length;

  useEffect(() => {
    if (hintStep !== 2 || !nextTab) return;
    onPulseTab(nextTab);
    // Deliberately fire when the highlighted hint target changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hintStep, targetWord.word, nextRequiredTileId, level]);

  const handleHintClick = () => {
    if (hintStep === 0) {
      setHintStep(1);
      return;
    }
    if (hintStep === 1) {
      setHintStep(2);
      if (nextTab) onPulseTab(nextTab);
      return;
    }
    if (nextTab) onPulseTab(nextTab);
  };

  const handleHearWord = () => {
    void playWord(targetWord.word, targetWord.audioPath);
  };

  return (
    <section
      aria-label="Build the Word challenge"
      className="shrink-0 rounded-[28px] border-2 border-white bg-gradient-to-r from-[#EFF6FF] via-[#FFFFFF] to-[#F5F3FF] p-2.5 shadow-[0_6px_20px_rgba(80,100,160,0.12)] sm:p-3.5 wide:p-2.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1 rounded-full bg-white/85 p-1 shadow-inner">
          {LEVEL_OPTIONS.map((option) => {
            const active = option.level === level;
            return (
              <button
                key={option.level}
                type="button"
                onClick={() => onLevelChange(option.level)}
                aria-pressed={active}
                aria-label={option.ariaLabel}
                title={option.ariaLabel}
                className={`whitespace-nowrap rounded-full px-2.5 py-1.5 text-sm font-extrabold leading-none transition sm:px-3 sm:text-base ${
                  active
                    ? 'bg-[#3B82F6] text-white shadow-[0_2px_0_#2563EB]'
                    : 'text-[#64748B] hover:bg-[#EFF6FF]'
                }`}
              >
                <span aria-hidden="true">{option.stars}</span>
              </button>
            );
          })}
        </div>
        <div
          aria-label={`${stars} stars earned`}
          className="flex items-center gap-1 rounded-full border-2 border-[#FDE68A] bg-[#FFFBEB] px-3 py-1 text-sm font-black text-[#B45309]"
        >
          <span aria-hidden="true">⭐</span>
          <span>{stars}</span>
        </div>
      </div>

      <div className="mt-2.5 flex flex-wrap items-center gap-2.5 sm:flex-nowrap sm:gap-3.5">
        <button
          type="button"
          onClick={handleHearWord}
          aria-label="Hear target word"
          title="Hear target word"
          className="tile-3d relative flex h-16 w-16 shrink-0 items-center justify-center rounded-[22px] border-2 border-white bg-white/90 text-4xl shadow-[0_5px_0_#E2D6C6] sm:h-20 sm:w-20 sm:text-5xl wide:h-14 wide:w-14 wide:text-3xl"
        >
          <span aria-hidden="true">{targetWord.emoji}</span>
          <span
            aria-hidden="true"
            className="pointer-events-none absolute -bottom-1 -right-1 flex h-6 w-6 items-center justify-center rounded-full border-2 border-white bg-[#3B82F6] text-[11px] leading-none text-white shadow-sm"
          >
            🔊
          </span>
        </button>

        <div className="flex min-w-0 flex-1 basis-[150px] items-center">
          {challengeSolved ? (
            <span
              aria-hidden="true"
              className="animate-pop-in text-3xl leading-none sm:text-4xl"
            >
              🎉
            </span>
          ) : matchesTarget ? (
            <div aria-hidden="true" className="flex items-center gap-2">
              <span className="flex h-9 items-center rounded-full border-2 border-[#FFE0B2] bg-gradient-to-r from-[#FFF7E6] to-[#EAF5FF] px-3 text-base font-black leading-none text-[#D4B28C] shadow-inner sm:h-10 sm:text-lg">
                › › ›
              </span>
              <span className="text-2xl leading-none">👉</span>
              <span className="animate-slide-nudge inline-flex h-10 w-10 items-center justify-center rounded-full border-[3px] border-white bg-gradient-to-br from-[#FFD166] to-[#FF9F68] text-lg shadow-[0_0_18px_rgba(251,191,36,0.9),0_4px_0_#D97706] sm:h-11 sm:w-11 sm:text-xl">
                ⭐
              </span>
            </div>
          ) : hintStep >= 1 ? (
            <div aria-hidden="true" className="flex flex-wrap items-center gap-1.5">
              {targetWord.hintTiles.map((tileId, i) => {
                const filled = wordTiles[i]?.tileId === tileId;
                const isNext = hintStep === 2 && i === nextRequiredIndex && nextGrapheme;
                return (
                  <span
                    key={i}
                    className={`flex h-9 min-w-8 items-center justify-center rounded-xl border-[3px] px-1.5 text-base font-black leading-none sm:h-10 sm:min-w-9 sm:text-lg ${
                      filled
                        ? 'border-[#6EE7B7] bg-[#ECFDF5] text-[#047857] shadow-[0_3px_0_#A7F3D0]'
                        : isNext
                          ? 'animate-hint-bounce border-[#FBBF24] bg-[#FFFBEB] text-[#B45309] shadow-[0_0_16px_rgba(251,191,36,0.85),0_3px_0_#FCD34D]'
                          : 'border-dashed border-[#D6B48F] bg-[#FFF8EE]'
                    }`}
                  >
                    {filled ? '✓' : isNext ? nextGrapheme : ''}
                  </span>
                );
              })}
              {hintStep === 2 && hasExtraTiles && (
                <span className="flex h-7 w-7 items-center justify-center rounded-full border-2 border-[#FCA5A5] bg-[#FEF2F2] text-sm leading-none text-[#B91C1C]">
                  ⌫
                </span>
              )}
            </div>
          ) : null}
        </div>

        <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
          <button
            type="button"
            onClick={handleHearWord}
            aria-label="Hear word"
            title="Hear word"
            className="btn-3d rounded-2xl border-2 border-[#93C5FD] bg-[#EFF6FF] px-3.5 py-2 text-xl font-extrabold text-[#1D4ED8] sm:text-2xl"
            style={{ ['--btn-depth' as string]: '#60A5FA' }}
          >
            <span aria-hidden="true">🔊</span>
          </button>
          <button
            type="button"
            onClick={handleHintClick}
            aria-label="Hint"
            title="Hint"
            className="btn-3d rounded-2xl border-2 border-[#FDE68A] bg-[#FFFBEB] px-3.5 py-2 text-xl font-extrabold text-[#B45309] sm:text-2xl"
            style={{ ['--btn-depth' as string]: '#FCD34D' }}
          >
            <span aria-hidden="true">💡</span>
          </button>
          {challengeSolved && (
            <button
              type="button"
              onClick={onNextWord}
              aria-label="Next word"
              title="Next word"
              className="btn-3d animate-hint-bounce rounded-2xl border-2 border-[#6EE7B7] bg-[#10B981] px-4 py-2 text-xl font-black text-white sm:text-2xl"
              style={{ ['--btn-depth' as string]: '#047857' }}
            >
              <span aria-hidden="true">➡️</span>
            </button>
          )}
        </div>
      </div>
    </section>
  );
}
