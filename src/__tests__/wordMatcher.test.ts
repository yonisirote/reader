import { describe, expect, it } from 'vitest';
import { PHONEME_LIST, PHONEMES } from '../data/phonemes';
import {
  TILE_LIST,
  TILES,
  formatGrapheme,
  getTilePhoneme,
  getTilesByTab,
} from '../data/tiles';
import { WORD_LIST, WORDS_BY_TEXT, getChallengeWords } from '../data/words';
import {
  cycleVariantIndex,
  getPhonemeSequence,
  getSpelledWord,
  matchBuiltWord,
  matchesChallengeTarget,
  type WordTileInstance,
} from '../engine/wordMatcher';

let nextId = 0;
function tile(tileId: string, variantIndex = 0): WordTileInstance {
  nextId += 1;
  return { instanceId: `i${nextId}`, tileId, variantIndex };
}

describe('phonics data integrity', () => {
  it('has all 44 phonemes with unique ids and audio paths', () => {
    expect(PHONEME_LIST).toHaveLength(44);
    expect(new Set(PHONEME_LIST.map((p) => p.id)).size).toBe(44);
    for (const p of PHONEME_LIST) {
      expect(PHONEMES[p.id]).toBe(p);
      if (p.id === 'silent_e') {
        expect(p.audioPath).toBe('');
        expect(p.isSilent).toBe(true);
      } else {
        expect(p.audioPath).toBe(`/audio/phonemes/${p.id}.mp3`);
      }
    }
  });

  it('has valid tile definitions and phoneme references', () => {
    expect(getTilesByTab('alphabet').map((t) => t.id)).toEqual(
      'abcdefghijklmnopqrstuvwxyz'.split(''),
    );
    expect(getTilesByTab('digraphs')).toHaveLength(8);
    expect(getTilesByTab('vowel_teams')).toHaveLength(16);
    expect(TILE_LIST).toHaveLength(50);
    for (const def of TILE_LIST) {
      expect(TILES[def.id]).toBe(def);
      expect(def.phonemeIds.length).toBeGreaterThan(0);
      for (const phonemeId of def.phonemeIds) {
        expect(PHONEMES[phonemeId]).toBeDefined();
      }
    }
  });

  it('has word entries whose hint tiles and phonemes are valid', () => {
    expect(WORD_LIST.length).toBeGreaterThanOrEqual(140);
    const words = new Set<string>();
    for (const entry of WORD_LIST) {
      expect(words.has(entry.word)).toBe(false);
      words.add(entry.word);
      expect(entry.audioPath).toBe(`/audio/words/${entry.word}.mp3`);
      expect(entry.hintTiles.length).toBeGreaterThan(0);
      const spelled = entry.hintTiles
        .map((tileId) => {
          expect(TILES[tileId], `unknown tile ${tileId} in ${entry.word}`).toBeDefined();
          return TILES[tileId].grapheme;
        })
        .join('');
      expect(spelled).toBe(entry.word);
      for (const phonemeId of entry.canonicalPhonemes) {
        expect(PHONEMES[phonemeId], `unknown phoneme ${phonemeId} in ${entry.word}`).toBeDefined();
      }
      for (const alt of entry.altPhonemes ?? []) {
        for (const phonemeId of alt) {
          expect(PHONEMES[phonemeId], `unknown alt phoneme ${phonemeId} in ${entry.word}`).toBeDefined();
        }
      }
      expect(WORDS_BY_TEXT[entry.word]).toBe(entry);
    }
  });

  it('marks challenge words for each level', () => {
    for (const level of [1, 2, 3] as const) {
      const list = getChallengeWords(level);
      expect(list.length).toBeGreaterThanOrEqual(20);
      for (const entry of list) {
        expect(entry.challengeLevel).toBe(level);
      }
    }
  });

  it('formats graphemes and resolves tile phonemes with wraparound', () => {
    expect(formatGrapheme('sh', true)).toBe('SH');
    expect(formatGrapheme('SH', false)).toBe('sh');
    expect(getTilePhoneme('a', 0).id).toBe('a_short');
    expect(getTilePhoneme('a', 1).id).toBe('a_long');
    expect(getTilePhoneme('a', 3).id).toBe('a_short');
    expect(getTilePhoneme('e', 2).id).toBe('silent_e');
  });
});

describe('wordMatcher', () => {
  it('builds the spelled word from tiles', () => {
    expect(getSpelledWord([tile('sh'), tile('i'), tile('p')])).toBe('ship');
    expect(getSpelledWord([tile('s'), tile('h'), tile('i'), tile('p')])).toBe('ship');
    expect(getSpelledWord([tile('c'), tile('a'), tile('k'), tile('e')])).toBe('cake');
  });

  it('returns phoneme sequence for tiles', () => {
    expect(getPhonemeSequence([tile('sh'), tile('i'), tile('p')])).toEqual([
      'sh',
      'i_short',
      'p',
    ]);
    expect(getPhonemeSequence([tile('c'), tile('a', 1), tile('k'), tile('e', 2)])).toEqual([
      'k',
      'a_long',
      'k',
      'silent_e',
    ]);
  });

  it('cycles tile variant indices', () => {
    expect(cycleVariantIndex('a', 0)).toBe(1);
    expect(cycleVariantIndex('a', 1)).toBe(2);
    expect(cycleVariantIndex('a', 2)).toBe(0);
    expect(cycleVariantIndex('c', 0)).toBe(1);
    expect(cycleVariantIndex('c', 1)).toBe(0);
    expect(cycleVariantIndex('b', 0)).toBe(0);
  });

  it('matches challenge targets by spelling regardless of tile grouping', () => {
    const ship = WORDS_BY_TEXT['ship'];
    const leaf = WORDS_BY_TEXT['leaf'];
    expect(ship).toBeDefined();
    expect(leaf).toBeDefined();
    if (!ship || !leaf) return;

    expect(matchesChallengeTarget([tile('sh'), tile('i'), tile('p')], ship)).toBe(true);
    expect(matchesChallengeTarget([tile('s'), tile('h'), tile('i'), tile('p')], ship)).toBe(true);
    expect(matchesChallengeTarget([tile('sh'), tile('i'), tile('p'), tile('s')], ship)).toBe(false);
    expect(matchesChallengeTarget([tile('l'), tile('ea'), tile('f')], leaf)).toBe(true);
    expect(matchesChallengeTarget([tile('l'), tile('e'), tile('a'), tile('f')], leaf)).toBe(true);
  });

  it('recognizes canonical real words', () => {
    const result = matchBuiltWord([tile('d'), tile('o'), tile('g')]);
    expect(result.entry?.word).toBe('dog');
    expect(result.matchesCanonicalPronunciation).toBe(true);

    const ship = matchBuiltWord([tile('sh'), tile('i'), tile('p')]);
    expect(ship.entry?.word).toBe('ship');
    expect(ship.matchesCanonicalPronunciation).toBe(true);
  });

  it('accepts individual-letter spelling when all tiles are default variants', () => {
    const result = matchBuiltWord([tile('s'), tile('h'), tile('i'), tile('p')]);
    expect(result.entry?.word).toBe('ship');
    expect(result.matchesCanonicalPronunciation).toBe(true);

    const leaf = matchBuiltWord([tile('l'), tile('e'), tile('a'), tile('f')]);
    expect(leaf.entry?.word).toBe('leaf');
    expect(leaf.matchesCanonicalPronunciation).toBe(true);
  });

  it('flags explicit vowel variant overrides as non-canonical', () => {
    const result = matchBuiltWord([tile('d'), tile('o', 1), tile('g')]);
    expect(result.entry?.word).toBe('dog');
    expect(result.matchesCanonicalPronunciation).toBe(false);
  });

  it('returns null for silly non-words', () => {
    const result = matchBuiltWord([tile('z'), tile('o'), tile('g')]);
    expect(result.entry).toBeNull();
    expect(result.matchesCanonicalPronunciation).toBe(false);
  });

  it('handles homograph READ with both long E and short E pronunciations', () => {
    const longE = matchBuiltWord([tile('r'), tile('ea', 0), tile('d')]);
    expect(longE.entry?.word).toBe('read');
    expect(longE.matchesCanonicalPronunciation).toBe(true);

    const shortE = matchBuiltWord([tile('r'), tile('ea', 1), tile('d')]);
    expect(shortE.entry?.word).toBe('read');
    expect(shortE.matchesCanonicalPronunciation).toBe(true);
  });

  it('handles silent E in CAKE and filters it from active phonemes', () => {
    const canonical = matchBuiltWord([tile('c'), tile('a', 1), tile('k'), tile('e', 2)]);
    expect(canonical.entry?.word).toBe('cake');
    expect(canonical.matchesCanonicalPronunciation).toBe(true);

    // Letter-by-letter default spelling is accepted as a real word attempt.
    const byLetters = matchBuiltWord([
      tile('c'),
      tile('a'),
      tile('k'),
      tile('e'),
    ]);
    expect(byLetters.entry?.word).toBe('cake');
    expect(byLetters.matchesCanonicalPronunciation).toBe(true);

    // Explicit long A but non-silent E is a mismatch.
    const wrongEnding = matchBuiltWord([
      tile('c'),
      tile('a', 1),
      tile('k'),
      tile('e', 0),
    ]);
    expect(wrongEnding.entry?.word).toBe('cake');
    expect(wrongEnding.matchesCanonicalPronunciation).toBe(false);
  });

  it('handles vowel team variant words like BOOK and SNOW', () => {
    const book = matchBuiltWord([tile('b'), tile('oo', 1), tile('k')]);
    expect(book.entry?.word).toBe('book');
    expect(book.matchesCanonicalPronunciation).toBe(true);

    const snow = matchBuiltWord([tile('s'), tile('n'), tile('ow', 1)]);
    expect(snow.entry?.word).toBe('snow');
    expect(snow.matchesCanonicalPronunciation).toBe(true);

    const bow = matchBuiltWord([tile('b'), tile('ow', 0)]);
    expect(bow.entry?.word).toBe('bow');
    expect(bow.matchesCanonicalPronunciation).toBe(true);
  });
});
