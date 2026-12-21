import { TILES, getTilePhoneme } from '../data/tiles';
import { WORDS_BY_TEXT, type WordEntry } from '../data/words';
import { computeSoundGroups } from './phonemeGroups';

export interface WordTileInstance {
  instanceId: string;
  tileId: string;
  variantIndex: number;
}

export function getSpelledWord(tiles: WordTileInstance[]): string {
  return tiles.map((t) => TILES[t.tileId]?.grapheme ?? '').join('');
}

export function getPhonemeSequence(tiles: WordTileInstance[]): string[] {
  return tiles.map((t) => getTilePhoneme(t.tileId, t.variantIndex).id);
}

export function cycleVariantIndex(tileId: string, currentVariantIndex: number): number {
  const tileDef = TILES[tileId];
  if (!tileDef) {
    throw new Error(`Unknown tile id: ${tileId}`);
  }
  const count = tileDef.phonemeIds.length;
  const normalized = ((currentVariantIndex % count) + count) % count;
  return (normalized + 1) % count;
}

function sequencesEqual(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export function matchBuiltWord(
  tiles: WordTileInstance[],
  groupVariantOverrides?: Record<string, number>,
): {
  entry: WordEntry | null;
  matchesCanonicalPronunciation: boolean;
} {
  const spelled = getSpelledWord(tiles);
  const entry = WORDS_BY_TEXT[spelled] ?? null;
  if (!entry) {
    return { entry: null, matchesCanonicalPronunciation: false };
  }

  const groups = computeSoundGroups(tiles, groupVariantOverrides);
  const activePhonemes = groups
    .filter((g) => g.phonemeId !== 'silent_e')
    .map((g) => g.phonemeId);
  const matchesCanonical = sequencesEqual(activePhonemes, entry.canonicalPhonemes);
  const matchesAlt = (entry.altPhonemes ?? []).some((alt) =>
    sequencesEqual(activePhonemes, alt),
  );
  if (matchesCanonical || matchesAlt) {
    return { entry, matchesCanonicalPronunciation: true };
  }

  // Children may spell a word with individual letter tiles (e.g. S-H-I-P instead
  // of SH-I-P). If every tile is still on its default variant, accept the
  // pronunciation as canonical; an explicit non-default variant or a group
  // variant override is a mismatch.
  const allDefaultVariants =
    tiles.length > 0 && tiles.every((t) => t.variantIndex === 0);
  const hasGroupOverride = groups.some((g) => {
    const value = groupVariantOverrides?.[g.groupKey];
    return typeof value === 'number';
  });
  if (allDefaultVariants && !hasGroupOverride) {
    return { entry, matchesCanonicalPronunciation: true };
  }

  return { entry, matchesCanonicalPronunciation: false };
}

export function matchesChallengeTarget(
  tiles: WordTileInstance[],
  target: WordEntry,
): boolean {
  return getSpelledWord(tiles) === target.word;
}
