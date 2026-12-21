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

const LEVEL_OPTIONS: { level: ChallengeLevel; label: string }[] = [
  { level: 1, label: '⭐ Easy' },
  { level: 2, label: '🌟 Digraphs' },
  { level: 3, label: '🚀 Vowel Teams' },
];

const TAB_LABELS: Record<BankTab, string> = {
  alphabet: 'A–Z',
  digraphs: 'SH · TH',
  vowel_teams: 'EA · OO',
};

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

  const nextRequiredTileId = useMemo(() => {
    if (matchesTarget) return null;
    for (let i = 0; i < targetWord.hintTiles.length; i++) {
      if (wordTiles[i]?.tileId !== targetWord.hintTiles[i]) {
        return targetWord.hintTiles[i];
      }
    }
    return null;
  }, [matchesTarget, targetWord, wordTiles]);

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
                className={`whitespace-nowrap rounded-full px-2.5 py-1.5 text-[11px] font-extrabold transition sm:px-3 sm:text-xs ${
                  active
                    ? 'bg-[#3B82F6] text-white shadow-[0_2px_0_#2563EB]'
                    : 'text-[#64748B] hover:bg-[#EFF6FF]'
                }`}
              >
                {option.label}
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
        <div
          aria-label={targetWord.word}
          className="flex h-16 w-16 shrink-0 items-center justify-center rounded-[22px] border-2 border-white bg-white/90 text-4xl shadow-[0_5px_0_#E2D6C6] sm:h-20 sm:w-20 sm:text-5xl wide:h-14 wide:w-14 wide:text-3xl"
        >
          {targetWord.emoji}
        </div>

        <div className="min-w-0 flex-1 basis-[150px]">
          {challengeSolved ? (
            <p className="animate-pop-in text-base font-black leading-tight text-[#15803D] sm:text-lg">
              🎉 You built and read it! Tap Next Word ➡️
            </p>
          ) : matchesTarget ? (
            <p className="animate-hint-bounce text-sm font-black leading-tight text-[#1D4ED8] sm:text-base">
              Awesome! Slide across your word to read it! 👉
            </p>
          ) : (
            <p className="text-sm font-extrabold leading-tight text-[#3F3D56] sm:text-base">
              Can you build the word for this picture?
            </p>
          )}

          {hintStep >= 1 && (
            <div className="mt-1.5 rounded-2xl bg-white/85 px-2.5 py-1.5 text-xs font-bold text-[#7C5C3E] shadow-sm sm:text-sm">
              {hintStep === 1 ? (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span>This word has {targetWord.hintTiles.length} tiles:</span>
                  <span className="flex items-center gap-1" aria-hidden="true">
                    {targetWord.hintTiles.map((_, i) => (
                      <span
                        key={i}
                        className="inline-block h-4 w-4 rounded-md border-2 border-dashed border-[#D6B48F] bg-[#FFF8EE]"
                      />
                    ))}
                  </span>
                </div>
              ) : nextRequiredTileId && nextTab ? (
                <span className="flex flex-wrap items-center gap-1.5">
                  <span>Next tile:</span>
                  <span className="inline-flex min-w-7 items-center justify-center rounded-lg border-2 border-[#93C5FD] bg-[#EFF6FF] px-1.5 py-0.5 text-sm font-black text-[#2563EB]">
                    {nextGrapheme}
                  </span>
                  <span>
                    Look in the{' '}
                    <span className="rounded-md bg-[#FFFBEB] px-1.5 py-0.5 font-black text-[#B45309] ring-2 ring-[#FDE68A]">
                      {TAB_LABELS[nextTab]}
                    </span>{' '}
                    tab! ✨
                  </span>
                </span>
              ) : hasExtraTiles ? (
                <span>You have extra tiles! Tap × on a tile to remove one.</span>
              ) : (
                <span>Listen for each sound and slide across to blend!</span>
              )}
            </div>
          )}
        </div>

        <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
          <button
            type="button"
            onClick={handleHearWord}
            className="btn-3d rounded-2xl border-2 border-[#93C5FD] bg-[#EFF6FF] px-3 py-2 text-xs font-extrabold text-[#1D4ED8] sm:text-sm"
            style={{ ['--btn-depth' as string]: '#60A5FA' }}
          >
            🔊 Hear Word
          </button>
          <button
            type="button"
            onClick={handleHintClick}
            className="btn-3d rounded-2xl border-2 border-[#FDE68A] bg-[#FFFBEB] px-3 py-2 text-xs font-extrabold text-[#B45309] sm:text-sm"
            style={{ ['--btn-depth' as string]: '#FCD34D' }}
          >
            💡 Hint{hintStep > 0 ? ` ${Math.min(hintStep, 2)}` : ''}
          </button>
          {challengeSolved && (
            <button
              type="button"
              onClick={onNextWord}
              className="btn-3d animate-pop-in rounded-2xl border-2 border-[#6EE7B7] bg-[#10B981] px-4 py-2 text-sm font-black text-white"
              style={{ ['--btn-depth' as string]: '#047857' }}
            >
              Next Word ➡️
            </button>
          )}
        </div>
      </div>
    </section>
  );
}
