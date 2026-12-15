import { TILES, getTilePhoneme } from '../data/tiles';
import { WORDS_BY_TEXT, type WordEntry } from '../data/words';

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

export function matchBuiltWord(tiles: WordTileInstance[]): {
  entry: WordEntry | null;
  matchesCanonicalPronunciation: boolean;
} {
  const spelled = getSpelledWord(tiles);
  const entry = WORDS_BY_TEXT[spelled] ?? null;
  if (!entry) {
    return { entry: null, matchesCanonicalPronunciation: false };
  }

  const activePhonemes = getPhonemeSequence(tiles).filter((id) => id !== 'silent_e');
  const matchesCanonical = sequencesEqual(activePhonemes, entry.canonicalPhonemes);
  const matchesAlt = (entry.altPhonemes ?? []).some((alt) =>
    sequencesEqual(activePhonemes, alt),
  );
  if (matchesCanonical || matchesAlt) {
    return { entry, matchesCanonicalPronunciation: true };
  }

  // Children may spell a word with individual letter tiles (e.g. S-H-I-P instead
  // of SH-I-P). If every tile is still on its default variant, accept the
  // pronunciation as canonical; an explicit non-default variant is a mismatch.
  const allDefaultVariants =
    tiles.length > 0 && tiles.every((t) => t.variantIndex === 0);
  if (allDefaultVariants) {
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
