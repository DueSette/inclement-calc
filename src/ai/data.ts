// Game tables as the AI reads them: gBattleMoves, gBaseStats, item data.

import { items, moves, species, type Move } from "../data/inclement.ts";

export interface BattleMoveData {
  name: string;
  power: number;
  type: string;
  accuracy: number;
  pp: number;
  priority: number;
  effect: string;
  secondaryEffectChance: number;
  target: string;
  argument: number | string;
  /** "SPLIT_PHYSICAL" | "SPLIT_SPECIAL" | "SPLIT_STATUS" (the table's own split; see GetBattleMoveSplit). */
  split: string;
  flags: Set<string>;
}

const moveCache = new Map<string, BattleMoveData>();
const NONE_MOVE: BattleMoveData = {
  name: "-", power: 0, type: "Normal", accuracy: 0, pp: 0, priority: 0, effect: "EFFECT_HIT",
  secondaryEffectChance: 0, target: "MOVE_TARGET_SELECTED", argument: 0, split: "SPLIT_PHYSICAL", flags: new Set(),
};

/** gBattleMoves[move] */
export function gBattleMoves(move: string): BattleMoveData {
  let m = moveCache.get(move);
  if (m) return m;
  const d: Move | undefined = moves[move];
  if (!d) return NONE_MOVE;
  m = {
    name: d.name, power: d.power, type: d.type, accuracy: d.accuracy, pp: d.pp, priority: d.priority,
    effect: d.effect, secondaryEffectChance: d.secondaryEffectChance, target: d.target,
    argument: d.argument as number | string,
    split: d.category === "Physical" ? "SPLIT_PHYSICAL" : d.category === "Special" ? "SPLIT_SPECIAL" : "SPLIT_STATUS",
    flags: new Set(d.flags),
  };
  moveCache.set(move, m);
  return m;
}
/** gBattleMoves[move].flags & flag */
export const moveHasFlag = (move: string, flag: string) => gBattleMoves(move).flags.has(flag);

export interface BaseStats {
  baseHP: number;
  baseAttack: number;
  baseDefense: number;
  baseSpeed: number;
  baseSpAttack: number;
  baseSpDefense: number;
  type1: string;
  type2: string;
  /** NUM_ABILITY_SLOTS (3) entries, "ABILITY_NONE" for empty. */
  abilities: string[];
  /** Weight in hectograms (GetSpeciesWeight). */
  weight: number;
}
const baseCache = new Map<string, BaseStats>();
/** gBaseStats[species] */
export function gBaseStats(sp: string): BaseStats {
  let b = baseCache.get(sp);
  if (b) return b;
  const s = species[sp];
  if (!s) return { baseHP: 0, baseAttack: 0, baseDefense: 0, baseSpeed: 0, baseSpAttack: 0, baseSpDefense: 0,
    type1: "Normal", type2: "Normal", abilities: ["ABILITY_NONE", "ABILITY_NONE", "ABILITY_NONE"], weight: 0 };
  b = {
    baseHP: s.baseStats.hp, baseAttack: s.baseStats.atk, baseDefense: s.baseStats.def, baseSpeed: s.baseStats.spe,
    baseSpAttack: s.baseStats.spa, baseSpDefense: s.baseStats.spd, type1: s.types[0], type2: s.types[1] ?? s.types[0],
    abilities: [0, 1, 2].map((i) => s.abilities[i] ?? "ABILITY_NONE"), weight: s.weight,
  };
  baseCache.set(sp, b);
  return b;
}

/** ItemId_GetHoldEffect */
export const ItemId_GetHoldEffect = (item: string) => items[item]?.holdEffect ?? "HOLD_EFFECT_NONE";
/** ItemId_GetHoldEffectParam */
export const ItemId_GetHoldEffectParam = (item: string) => items[item]?.holdEffectParam ?? 0;
/** ItemId_GetPocket: "POCKET_BERRIES" etc. */
export const ItemId_GetPocket = (item: string) => items[item]?.pocket ?? "POCKET_NONE";
/** ItemId_GetSecondaryId: a type id for plates, gems... */
export const ItemId_GetSecondaryId = (item: string) => items[item]?.secondaryId ?? 0;
