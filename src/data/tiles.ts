import { PHONEMES, type PhonemeDef } from './phonemes';

export type TileCategory = 'vowel' | 'consonant' | 'digraph' | 'vowel_team';
export type BankTab = 'alphabet' | 'digraphs' | 'vowel_teams';

export interface TileDef {
  id: string;
  grapheme: string;
  category: TileCategory;
  tab: BankTab;
  phonemeIds: string[];
}

function tile(
  id: string,
  grapheme: string,
  category: TileCategory,
  tab: BankTab,
  phonemeIds: string[],
): TileDef {
  return { id, grapheme, category, tab, phonemeIds };
}

// Alphabet tab, a–z in alphabetical order
const ALPHABET_TILES: TileDef[] = [
  tile('a', 'a', 'vowel', 'alphabet', ['a_short', 'a_long', 'a_broad']),
  tile('b', 'b', 'consonant', 'alphabet', ['b']),
  tile('c', 'c', 'consonant', 'alphabet', ['k', 's']),
  tile('d', 'd', 'consonant', 'alphabet', ['d']),
  tile('e', 'e', 'vowel', 'alphabet', ['e_short', 'e_long', 'silent_e']),
  tile('f', 'f', 'consonant', 'alphabet', ['f']),
  tile('g', 'g', 'consonant', 'alphabet', ['g', 'j']),
  tile('h', 'h', 'consonant', 'alphabet', ['h']),
  tile('i', 'i', 'vowel', 'alphabet', ['i_short', 'i_long']),
  tile('j', 'j', 'consonant', 'alphabet', ['j']),
  tile('k', 'k', 'consonant', 'alphabet', ['k']),
  tile('l', 'l', 'consonant', 'alphabet', ['l']),
  tile('m', 'm', 'consonant', 'alphabet', ['m']),
  tile('n', 'n', 'consonant', 'alphabet', ['n']),
  tile('o', 'o', 'vowel', 'alphabet', ['o_short', 'o_long', 'oo_long']),
  tile('p', 'p', 'consonant', 'alphabet', ['p']),
  tile('q', 'q', 'consonant', 'alphabet', ['kw']),
  tile('r', 'r', 'consonant', 'alphabet', ['r']),
  tile('s', 's', 'consonant', 'alphabet', ['s', 'z']),
  tile('t', 't', 'consonant', 'alphabet', ['t']),
  tile('u', 'u', 'vowel', 'alphabet', ['u_short', 'u_long_yu', 'oo_long']),
  tile('v', 'v', 'consonant', 'alphabet', ['v']),
  tile('w', 'w', 'consonant', 'alphabet', ['w']),
  tile('x', 'x', 'consonant', 'alphabet', ['ks']),
  tile('y', 'y', 'consonant', 'alphabet', ['y_cons', 'i_long', 'e_long']),
  tile('z', 'z', 'consonant', 'alphabet', ['z']),
];

// Digraphs tab
const DIGRAPH_TILES: TileDef[] = [
  tile('sh', 'sh', 'digraph', 'digraphs', ['sh']),
  tile('ch', 'ch', 'digraph', 'digraphs', ['ch']),
  tile('th', 'th', 'digraph', 'digraphs', ['th_unvoiced', 'th_voiced']),
  tile('wh', 'wh', 'digraph', 'digraphs', ['w']),
  tile('ph', 'ph', 'digraph', 'digraphs', ['f']),
  tile('ck', 'ck', 'digraph', 'digraphs', ['k']),
  tile('ng', 'ng', 'digraph', 'digraphs', ['ng']),
  tile('qu', 'qu', 'digraph', 'digraphs', ['kw']),
];

// Vowel Teams & R-Controlled tab
const VOWEL_TEAM_TILES: TileDef[] = [
  tile('ea', 'ea', 'vowel_team', 'vowel_teams', ['e_long', 'e_short', 'a_long']),
  tile('ee', 'ee', 'vowel_team', 'vowel_teams', ['e_long']),
  tile('ai', 'ai', 'vowel_team', 'vowel_teams', ['a_long']),
  tile('ay', 'ay', 'vowel_team', 'vowel_teams', ['a_long']),
  tile('oa', 'oa', 'vowel_team', 'vowel_teams', ['o_long']),
  tile('oo', 'oo', 'vowel_team', 'vowel_teams', ['oo_long', 'oo_short']),
  tile('ou', 'ou', 'vowel_team', 'vowel_teams', ['ou_ow']),
  tile('ow', 'ow', 'vowel_team', 'vowel_teams', ['ou_ow', 'o_long']),
  tile('oi', 'oi', 'vowel_team', 'vowel_teams', ['oi_oy']),
  tile('oy', 'oy', 'vowel_team', 'vowel_teams', ['oi_oy']),
  tile('aw', 'aw', 'vowel_team', 'vowel_teams', ['a_broad']),
  tile('ar', 'ar', 'vowel_team', 'vowel_teams', ['ar']),
  tile('or', 'or', 'vowel_team', 'vowel_teams', ['or']),
  tile('er', 'er', 'vowel_team', 'vowel_teams', ['er']),
  tile('ir', 'ir', 'vowel_team', 'vowel_teams', ['er']),
  tile('ur', 'ur', 'vowel_team', 'vowel_teams', ['er']),
];

export const TILE_LIST: TileDef[] = [
  ...ALPHABET_TILES,
  ...DIGRAPH_TILES,
  ...VOWEL_TEAM_TILES,
];

export const TILES: Record<string, TileDef> = Object.fromEntries(
  TILE_LIST.map((t) => [t.id, t]),
);

export function getTilesByTab(tab: BankTab): TileDef[] {
  return TILE_LIST.filter((t) => t.tab === tab);
}

export function formatGrapheme(grapheme: string, isUppercase: boolean): string {
  return isUppercase ? grapheme.toUpperCase() : grapheme.toLowerCase();
}

export function getTilePhoneme(tileId: string, variantIndex: number): PhonemeDef {
  const tileDef = TILES[tileId];
  if (!tileDef) {
    throw new Error(`Unknown tile id: ${tileId}`);
  }
  const count = tileDef.phonemeIds.length;
  if (count === 0) {
    throw new Error(`Tile has no phonemes: ${tileId}`);
  }
  const normalizedIndex = ((variantIndex % count) + count) % count;
  const phonemeId = tileDef.phonemeIds[normalizedIndex];
  const phonemeDef = PHONEMES[phonemeId];
  if (!phonemeDef) {
    throw new Error(`Unknown phoneme id: ${phonemeId} for tile ${tileId}`);
  }
  return phonemeDef;
}
