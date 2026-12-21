import { describe, expect, it } from 'vitest';
import { WORD_LIST, WORDS_BY_TEXT } from '../data/words';
import { TILES } from '../data/tiles';
import {
  computeSoundGroups,
  findGroupForTileIndex,
  getGroupPhonemeSequence,
} from '../engine/phonemeGroups';
import { matchBuiltWord, type WordTileInstance } from '../engine/wordMatcher';

let nextId = 0;
function tile(tileId: string, variantIndex = 0): WordTileInstance {
  nextId += 1;
  return { instanceId: `pg-${nextId}`, tileId, variantIndex };
}
function tilesFromIds(tileIds: string[]): WordTileInstance[] {
  return tileIds.map((tileId) => tile(tileId));
}
function phonemesOf(tiles: WordTileInstance[], overrides?: Record<string, number>): string[] {
  return getGroupPhonemeSequence(tiles, overrides);
}
function activePhonemesOf(
  tiles: WordTileInstance[],
  overrides?: Record<string, number>,
): string[] {
  return computeSoundGroups(tiles, overrides)
    .filter((g) => g.phonemeId !== 'silent_e')
    .map((g) => g.phonemeId);
}

describe('computeSoundGroups — double consonants, teams & Magic-E', () => {
  it('groups A-P-P-L-E with double P and automatic silent final E', () => {
    const tiles = tilesFromIds(['a', 'p', 'p', 'l', 'e']);
    const groups = computeSoundGroups(tiles);

    expect(groups).toHaveLength(4);
    expect(groups.map((g) => g.phonemeId)).toEqual([
      'a_short',
      'p',
      'l',
      'silent_e',
    ]);
    expect(groups[0].tileIndices).toEqual([0]);
    expect(groups[1].tileIndices).toEqual([1, 2]);
    expect(groups[1].isDoubleConsonant).toBe(true);
    expect(groups[1].matchedTileId).toBeUndefined();
    expect(groups[1].groupKey).toBe(
      `${tiles[1].instanceId}:${tiles[2].instanceId}`,
    );
    expect(groups[2].tileIndices).toEqual([3]);
    expect(groups[3].tileIndices).toEqual([4]);
    expect(groups[3].isAutoSilentE).toBe(true);
    expect(groups[3].phonemeId).toBe('silent_e');
    expect(groups[3].variantIndex).toBe(2);
  });

  it('groups M-O-O-N with an O+O vowel team defaulting to long OO', () => {
    const tiles = tilesFromIds(['m', 'o', 'o', 'n']);
    const groups = computeSoundGroups(tiles);

    expect(groups).toHaveLength(3);
    expect(groups.map((g) => g.phonemeId)).toEqual(['m', 'oo_long', 'n']);
    expect(groups[1].tileIndices).toEqual([1, 2]);
    expect(groups[1].matchedTileId).toBe('oo');
    expect(groups[1].variantIndex).toBe(0);
    expect(groups[1].variantCount).toBe(2);
    expect(groups[1].isDoubleConsonant).toBeUndefined();
    expect(groups[1].groupKey).toBe(
      `${tiles[1].instanceId}:${tiles[2].instanceId}`,
    );
  });

  it('auto-resolves B-O-O-K O+O to short OO', () => {
    const groups = computeSoundGroups(tilesFromIds(['b', 'o', 'o', 'k']));

    expect(groups).toHaveLength(3);
    expect(groups.map((g) => g.phonemeId)).toEqual(['b', 'oo_short', 'k']);
    expect(groups[1].matchedTileId).toBe('oo');
    expect(groups[1].variantIndex).toBe(1);
  });

  it('keeps B-O-O-P (nonsense word) at the default long OO', () => {
    const groups = computeSoundGroups(tilesFromIds(['b', 'o', 'o', 'p']));

    expect(groups).toHaveLength(3);
    expect(groups.map((g) => g.phonemeId)).toEqual(['b', 'oo_long', 'p']);
    expect(groups[1].matchedTileId).toBe('oo');
    expect(groups[1].variantIndex).toBe(0);
  });

  it('groups S-H-I-P with an S+H digraph team', () => {
    const tiles = tilesFromIds(['s', 'h', 'i', 'p']);
    const groups = computeSoundGroups(tiles);

    expect(groups).toHaveLength(3);
    expect(groups.map((g) => g.phonemeId)).toEqual(['sh', 'i_short', 'p']);
    expect(groups[0].matchedTileId).toBe('sh');
    expect(groups[0].tileIndices).toEqual([0, 1]);
  });

  it('groups L-E-A-F with an E+A vowel team', () => {
    const tiles = tilesFromIds(['l', 'e', 'a', 'f']);
    const groups = computeSoundGroups(tiles);

    expect(groups).toHaveLength(3);
    expect(groups.map((g) => g.phonemeId)).toEqual(['l', 'e_long', 'f']);
    expect(groups[1].matchedTileId).toBe('ea');
    expect(groups[1].tileIndices).toEqual([1, 2]);
  });

  it('auto-resolves B-R-E-A-D E+A to short E', () => {
    const groups = computeSoundGroups(tilesFromIds(['b', 'r', 'e', 'a', 'd']));

    expect(groups).toHaveLength(4);
    expect(groups.map((g) => g.phonemeId)).toEqual([
      'b',
      'r',
      'e_short',
      'd',
    ]);
    expect(groups[2].matchedTileId).toBe('ea');
    expect(groups[2].variantIndex).toBe(1);
    expect(groups[2].variantCount).toBe(3);
  });

  it('applies Magic-E to C-A-K-E and marks final E silent', () => {
    const tiles = tilesFromIds(['c', 'a', 'k', 'e']);
    const groups = computeSoundGroups(tiles);

    expect(groups).toHaveLength(4);
    expect(groups.map((g) => g.phonemeId)).toEqual([
      'k',
      'a_long',
      'k',
      'silent_e',
    ]);
    expect(groups[1].variantIndex).toBe(1);
    expect(groups[3].isAutoSilentE).toBe(true);
  });

  it('does not apply Magic-E to A-P-P-L-E / B-U-B-B-L-E', () => {
    expect(
      computeSoundGroups(tilesFromIds(['a', 'p', 'p', 'l', 'e'])).map(
        (g) => g.phonemeId,
      ),
    ).toEqual(['a_short', 'p', 'l', 'silent_e']);

    expect(
      computeSoundGroups(tilesFromIds(['b', 'u', 'b', 'b', 'l', 'e'])).map(
        (g) => g.phonemeId,
      ),
    ).toEqual(['b', 'u_short', 'b', 'l', 'silent_e']);
  });

  it('groups B-A-L-L with double L and broad A', () => {
    const tiles = tilesFromIds(['b', 'a', 'l', 'l']);
    const groups = computeSoundGroups(tiles);

    expect(groups).toHaveLength(3);
    expect(groups.map((g) => g.phonemeId)).toEqual(['b', 'a_broad', 'l']);
    expect(groups[1].variantIndex).toBe(2);
    expect(groups[2].tileIndices).toEqual([2, 3]);
    expect(groups[2].isDoubleConsonant).toBe(true);
  });

  it('groups R-A-B-B-I-T with double B', () => {
    const groups = computeSoundGroups(
      tilesFromIds(['r', 'a', 'b', 'b', 'i', 't']),
    );

    expect(groups).toHaveLength(5);
    expect(groups.map((g) => g.phonemeId)).toEqual([
      'r',
      'a_short',
      'b',
      'i_short',
      't',
    ]);
    expect(groups[2].tileIndices).toEqual([2, 3]);
    expect(groups[2].isDoubleConsonant).toBe(true);
  });

  it('auto-resolves final Y to long E in HAPPY and THIS/THAT to voiced TH', () => {
    const happy = computeSoundGroups(tilesFromIds(['h', 'a', 'p', 'p', 'y']));
    expect(happy.map((g) => g.phonemeId)).toEqual([
      'h',
      'a_short',
      'p',
      'e_long',
    ]);
    expect(happy[3].variantIndex).toBe(2);

    const voicedThis = computeSoundGroups(tilesFromIds(['t', 'h', 'i', 's']));
    expect(voicedThis.map((g) => g.phonemeId)).toEqual([
      'th_voiced',
      'i_short',
      's',
    ]);
    expect(voicedThis[0].matchedTileId).toBe('th');
    expect(voicedThis[0].variantIndex).toBe(1);
  });

  it('handles silent final E in HOUSE / MOUSE and vowel-team words', () => {
    const house = computeSoundGroups(
      tilesFromIds(['h', 'o', 'u', 's', 'e']),
    );
    expect(house).toHaveLength(4);
    expect(house.map((g) => g.phonemeId)).toEqual([
      'h',
      'ou_ow',
      's',
      'silent_e',
    ]);
    expect(house[1].matchedTileId).toBe('ou');
    expect(house[3].isAutoSilentE).toBe(true);
  });

  it('honors manual group variant overrides on O+O and flags MOON as non-canonical', () => {
    const tiles = tilesFromIds(['m', 'o', 'o', 'n']);
    const overrideKey = `${tiles[1].instanceId}:${tiles[2].instanceId}`;
    const overrides = { [overrideKey]: 1 };

    const groups = computeSoundGroups(tiles, overrides);
    expect(groups.map((g) => g.phonemeId)).toEqual(['m', 'oo_short', 'n']);
    expect(groups[1].variantIndex).toBe(1);
    expect(phonemesOf(tiles, overrides)).toEqual(['m', 'oo_short', 'n']);

    const match = matchBuiltWord(tiles, overrides);
    expect(match.entry?.word).toBe('moon');
    expect(match.matchesCanonicalPronunciation).toBe(false);
  });

  it('removing one O from M-O-O-N leaves a single short O', () => {
    const groups = computeSoundGroups(tilesFromIds(['m', 'o', 'n']));
    expect(groups).toHaveLength(3);
    expect(groups.map((g) => g.phonemeId)).toEqual(['m', 'o_short', 'n']);
    expect(groups[1].isDoubleConsonant).toBeUndefined();
    expect(groups[1].matchedTileId).toBeUndefined();
  });
});

describe('sound group helpers', () => {
  it('finds groups by tile index', () => {
    const tiles = tilesFromIds(['b', 'o', 'o', 'p']);
    const groups = computeSoundGroups(tiles);

    expect(findGroupForTileIndex(groups, 0)?.groupIndex).toBe(0);
    expect(findGroupForTileIndex(groups, 1)?.groupIndex).toBe(1);
    expect(findGroupForTileIndex(groups, 2)?.groupIndex).toBe(1);
    expect(findGroupForTileIndex(groups, 3)?.groupIndex).toBe(2);
    expect(findGroupForTileIndex(groups, 99)).toBeNull();
  });
});

describe('word data aligns with sound groups', () => {
  it('produces each word’s canonical pronunciation from its hint tiles', () => {
    for (const entry of WORD_LIST) {
      const tiles = tilesFromIds(entry.hintTiles);
      expect(
        activePhonemesOf(tiles),
        `${entry.word} (${entry.hintTiles.join('-')})`,
      ).toEqual(entry.canonicalPhonemes);
    }
  });

  it('recognizes every word entry as canonical from its hint tiles', () => {
    for (const entry of WORD_LIST) {
      const result = matchBuiltWord(tilesFromIds(entry.hintTiles));
      expect(result.entry?.word).toBe(entry.word);
      expect(result.matchesCanonicalPronunciation).toBe(true);
    }
  });

  it('resolves specific example words from WORDS_BY_TEXT', () => {
    expect(WORDS_BY_TEXT['moon'].canonicalPhonemes).toEqual([
      'm',
      'oo_long',
      'n',
    ]);
    expect(WORDS_BY_TEXT['book'].canonicalPhonemes).toEqual([
      'b',
      'oo_short',
      'k',
    ]);
    expect(WORDS_BY_TEXT['bread'].canonicalPhonemes).toEqual([
      'b',
      'r',
      'e_short',
      'd',
    ]);
    expect(WORDS_BY_TEXT['shell'].canonicalPhonemes).toEqual([
      'sh',
      'e_short',
      'l',
    ]);
    for (const entry of WORD_LIST) {
      for (const phonemeId of entry.canonicalPhonemes) {
        expect(phonemeId.length).toBeGreaterThan(0);
      }
    }
  });

  it('keeps all tile and phoneme ids in word hint tiles valid', () => {
    for (const entry of WORD_LIST) {
      const spelled = entry.hintTiles.map((id) => TILES[id].grapheme).join('');
      expect(spelled).toBe(entry.word);
    }
  });
});
