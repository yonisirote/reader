import { TILES, getTilePhoneme, type TileDef } from '../data/tiles';
import { WORDS_BY_TEXT } from '../data/words';
import type { WordTileInstance } from './wordMatcher';

export interface SoundGroup {
  groupIndex: number;
  groupKey: string; // single tile: tile.instanceId; pair: `${a.instanceId}:${b.instanceId}`
  tileIndices: number[]; // [i] or [i, i + 1]
  phonemeId: string;
  matchedTileId?: string;
  variantIndex: number;
  variantCount: number;
  isDoubleConsonant?: boolean;
  isAutoSilentE?: boolean;
}

const SINGLE_LETTER_VOWELS = new Set(['a', 'e', 'i', 'o', 'u']);

function tileDefForGroup(
  group: SoundGroup,
  tiles: WordTileInstance[],
): TileDef | undefined {
  if (group.matchedTileId) return TILES[group.matchedTileId];
  const tileIndex = group.tileIndices[0];
  if (tileIndex === undefined) return undefined;
  const tile = tiles[tileIndex];
  return tile ? TILES[tile.tileId] : undefined;
}

function isVowelOrVowelTeamGroup(
  group: SoundGroup,
  tiles: WordTileInstance[],
): boolean {
  const category = tileDefForGroup(group, tiles)?.category;
  return category === 'vowel' || category === 'vowel_team';
}

function getSpelledText(tiles: WordTileInstance[]): string {
  return tiles.map((t) => TILES[t.tileId]?.grapheme ?? '').join('');
}

export function computeSoundGroups(
  tiles: WordTileInstance[],
  groupVariantOverrides?: Record<string, number>,
): SoundGroup[] {
  const groups: SoundGroup[] = [];
  let i = 0;

  while (i < tiles.length) {
    const tile = tiles[i];
    const nextTile = i + 1 < tiles.length ? tiles[i + 1] : null;
    const tileDef = TILES[tile.tileId];
    const nextDef = nextTile ? TILES[nextTile.tileId] : undefined;

    let group: SoundGroup | null = null;

    if (
      nextTile &&
      tileDef &&
      nextDef &&
      tileDef.grapheme.length === 1 &&
      nextDef.grapheme.length === 1 &&
      tile.variantIndex === 0 &&
      nextTile.variantIndex === 0
    ) {
      const pair = tile.tileId + nextTile.tileId;
      const pairDef = TILES[pair];
      const groupKey = `${tile.instanceId}:${nextTile.instanceId}`;

      if (pairDef && pairDef.grapheme.length === 2) {
        const variantCount = pairDef.phonemeIds.length;
        const rawOverride = groupVariantOverrides?.[groupKey];
        const variantIndex =
          typeof rawOverride === 'number' && Number.isFinite(rawOverride)
            ? ((Math.trunc(rawOverride) % variantCount) + variantCount) % variantCount
            : 0;
        group = {
          groupIndex: groups.length,
          groupKey,
          tileIndices: [i, i + 1],
          phonemeId: getTilePhoneme(pair, variantIndex).id,
          matchedTileId: pair,
          variantIndex,
          variantCount,
        };
      } else if (tile.tileId === nextTile.tileId && tileDef.category === 'consonant') {
        group = {
          groupIndex: groups.length,
          groupKey,
          tileIndices: [i, i + 1],
          phonemeId: getTilePhoneme(tile.tileId, 0).id,
          variantIndex: 0,
          variantCount: 1,
          isDoubleConsonant: true,
        };
      }
    }

    if (group) {
      groups.push(group);
      i += 2;
    } else {
      const variantCount = tileDef ? tileDef.phonemeIds.length : 1;
      groups.push({
        groupIndex: groups.length,
        groupKey: tile.instanceId,
        tileIndices: [i],
        phonemeId: getTilePhoneme(tile.tileId, tile.variantIndex).id,
        variantIndex: tile.variantIndex,
        variantCount,
      });
      i += 1;
    }
  }

  // ── Automatic silent final E & Magic-E (CVCe) rules ──────────────────────
  const lastGroup = groups[groups.length - 1];
  if (lastGroup && lastGroup.tileIndices.length === 1 && groups.length >= 3) {
    const lastTileIndex = lastGroup.tileIndices[0];
    const lastTile = tiles[lastTileIndex];
    if (lastTile && lastTile.tileId === 'e' && lastTile.variantIndex === 0) {
      const prevGroup = groups[groups.length - 2];
      const prevDef = prevGroup ? tileDefForGroup(prevGroup, tiles) : undefined;
      const prevIsConsonant =
        prevDef?.category === 'consonant' || prevDef?.category === 'digraph';
      const hasEarlierVowel = groups
        .slice(0, -2)
        .some((g) => isVowelOrVowelTeamGroup(g, tiles));
      const potentialMagicGroup = groups[groups.length - 3];
      const magicVowelOverridden = Boolean(
        potentialMagicGroup &&
          potentialMagicGroup.tileIndices.length === 1 &&
          (() => {
            const mvTile = tiles[potentialMagicGroup.tileIndices[0]];
            return (
              mvTile &&
              SINGLE_LETTER_VOWELS.has(mvTile.tileId) &&
              mvTile.variantIndex !== 0
            );
          })(),
      );

      if (prevGroup && prevIsConsonant && hasEarlierVowel && !magicVowelOverridden) {
        lastGroup.phonemeId = 'silent_e';
        lastGroup.variantIndex = 2;
        lastGroup.isAutoSilentE = true;

        if (
          potentialMagicGroup &&
          potentialMagicGroup.tileIndices.length === 1 &&
          !prevGroup.isDoubleConsonant
        ) {
          const magicIndex = potentialMagicGroup.tileIndices[0];
          const magicTile = tiles[magicIndex];
          const magicDef = magicTile ? TILES[magicTile.tileId] : undefined;
          if (
            magicTile &&
            magicDef &&
            magicDef.category === 'vowel' &&
            magicDef.grapheme.length === 1 &&
            SINGLE_LETTER_VOWELS.has(magicTile.tileId) &&
            magicTile.variantIndex === 0 &&
            magicDef.phonemeIds.length > 1
          ) {
            potentialMagicGroup.variantIndex = 1;
            potentialMagicGroup.phonemeId = getTilePhoneme(magicTile.tileId, 1).id;
          }
        }
      }
    }
  }

  // ── Dictionary canonical-phoneme alignment ──────────────────────────────
  const spelled = getSpelledText(tiles);
  const entry = WORDS_BY_TEXT[spelled];
  if (entry && tiles.length > 0) {
    const allDefaultVariants = tiles.every((t) => t.variantIndex === 0);
    const hasGroupOverride = groups.some((g) => {
      const value = groupVariantOverrides?.[g.groupKey];
      return typeof value === 'number';
    });

    if (allDefaultVariants && !hasGroupOverride) {
      const last = groups[groups.length - 1];
      if (last && last.tileIndices.length === 1) {
        const lastTile = tiles[last.tileIndices[0]];
        if (
          lastTile &&
          lastTile.tileId === 'e' &&
          groups.length - 1 === entry.canonicalPhonemes.length
        ) {
          last.phonemeId = 'silent_e';
          last.variantIndex = 2;
          last.isAutoSilentE = true;
        }
      }

      const activeGroups = groups.filter((g) => g.phonemeId !== 'silent_e');
      if (activeGroups.length === entry.canonicalPhonemes.length) {
        for (let k = 0; k < activeGroups.length; k++) {
          const group = activeGroups[k];
          const targetPhoneme = entry.canonicalPhonemes[k];
          group.phonemeId = targetPhoneme;
          const def = tileDefForGroup(group, tiles);
          if (def) {
            const variantIndex = def.phonemeIds.indexOf(targetPhoneme);
            if (variantIndex >= 0) {
              group.variantIndex = variantIndex;
            }
          }
        }
      }
    }
  }

  return groups;
}

export function findGroupForTileIndex(
  groups: SoundGroup[],
  tileIndex: number,
): SoundGroup | null {
  for (const group of groups) {
    if (group.tileIndices.includes(tileIndex)) return group;
  }
  return null;
}

export function getGroupPhonemeSequence(
  tiles: WordTileInstance[],
  groupVariantOverrides?: Record<string, number>,
): string[] {
  return computeSoundGroups(tiles, groupVariantOverrides).map((g) => g.phonemeId);
}
