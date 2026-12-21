// The game's general battle code that the AI calls: battle_util.c, battle_main.c, battle_script_commands.c
// (and a few pokemon.c helpers), with the C names and parameter order. Everything reads the game's state from G.
// Damage goes through our engine (src/engine/damage.ts): engineBattle() builds its input from G.
//
// During move selection the turn has not started yet, so the parts of these functions that depend on the
// current action (turn order, the move being executed, effects recorded during the turn) see the state left
// over from the previous turn. Where the state does not carry that, the choice made is documented in place.

import { items, meta, species as allSpecies, typeChartFor } from "../data/inclement.ts";
import type { Battle, Battler, Field, MoveContext, Side, Status, WeatherKind, WeatherSource } from "../engine/battle.ts";
import { calculateDamage, speedStat } from "../engine/damage.ts";
import { mulModifier, uq } from "../engine/fixed.ts";
import { gBaseStats, gBattleMoves, ItemId_GetHoldEffect, ItemId_GetHoldEffectParam, ItemId_GetPocket, ItemId_GetSecondaryId, moveHasFlag } from "./data.ts";
import {
  BATTLE_OPPOSITE, BATTLE_PARTNER, C, G, GetBattlerSide, IsBattlerAlive, IsDoubleBattle, MAX_MON_MOVES,
  STAT_SPEED, gBitTable, idiv, partyOf, toU8,
  type BattleMon, type BattleState, type BattleStructPart, type DisableStruct, type PartyMon,
} from "./state.ts";

const TYPES = meta.types as string[];
const typeName = (id: number) => TYPES[id] ?? "Mystery";
const baseSpecies = (sp: string) => allSpecies[sp]?.baseSpecies ?? sp;

// ---------- State the game has but state.ts does not carry (all optional) ----------
// TODO(port): these globals are read when present; state.ts should grow them (see the report).

interface ExtraState {
  /** gBattleTerrain, as "BATTLE_TERRAIN_*". Default "BATTLE_TERRAIN_BUILDING". */
  battleTerrain: string;
  /** gBattlerByTurnOrder left over from the previous turn (see GetBattlerTurnOrderNum). */
  battlerByTurnOrder: number[];
  /** gChosenActionByBattler (B_ACTION_*). Default B_ACTION_USE_MOVE. */
  chosenActionByBattler: number[];
  /** gCurrMovePos (Last Resort). Default 0. */
  currMovePos: number;
  /** gSwapDamageCategory (Photon Geyser / Shell Side Arm). Default FALSE. */
  swapDamageCategory: boolean;
}
interface ExtraBattleStruct {
  /** gBattleStruct->choicedMove[battler]; "MOVE_NONE" or "MOVE_UNAVAILABLE" (0xFFFF) = none. */
  choicedMove: string[];
  /** gBattleStruct->ateBerry[side]: bit per party slot (Belch). */
  ateBerry: number[];
  /** gBattleStruct->usedHeldItems[partyIndex][side] (Recycle, Belch...). */
  usedHeldItems: string[][];
}
interface ExtraDisable {
  /** gDisableStructs[b].usedMoves: bit per move slot used since switching in (Last Resort). */
  usedMoves: number;
}
const xs = () => G as BattleState & Partial<ExtraState>;
const xbs = () => G.battleStruct as BattleStructPart & Partial<ExtraBattleStruct>;
const xds = (b: number) => G.disableStructs[b] as DisableStruct & Partial<ExtraDisable>;

/** Per-turn facts the game keeps in globals during the turn: gRandomTurnNumber checks and the
 * gProtectStructs quickDraw / usedCustapBerry flags, which GetWhoStrikesFirst sets and never clears.
 * Kept per state object (main.ts builds a fresh state for every run of the odds enumeration). */
interface TurnCache {
  randomTurnBelow: Map<number, boolean>;
  quickDraw: boolean[];
  usedCustapBerry: boolean[];
}
const turnCaches = new WeakMap<BattleState, TurnCache>();
function turnCache(): TurnCache {
  let t = turnCaches.get(G);
  if (!t) {
    t = { randomTurnBelow: new Map(), quickDraw: [false, false, false, false], usedCustapBerry: [false, false, false, false] };
    turnCaches.set(G, t);
  }
  return t;
}

// ---------- Macros (include/battle.h, battle_util.h, constants) ----------

/** IS_BATTLER_OF_TYPE */
export const IS_BATTLER_OF_TYPE = (battler: number, type: string) => {
  const m = G.battleMons[battler];
  return m.type1 === type || m.type2 === type || m.type3 === type;
};
/** IS_MOVE_STATUS: reads the table's split directly. */
export const IS_MOVE_STATUS = (move: string) => gBattleMoves(move).split === "SPLIT_STATUS";
/** IS_MOVE_PHYSICAL */
export const IS_MOVE_PHYSICAL = (move: string) => GetBattleMoveSplit(move) === "SPLIT_PHYSICAL";
/** IS_MOVE_SPECIAL */
export const IS_MOVE_SPECIAL = (move: string) => GetBattleMoveSplit(move) === "SPLIT_SPECIAL";
/** GET_MOVE_TYPE(move, type): the type SetTypeBeforeUsingMove picked, else the move's own. */
export const GET_MOVE_TYPE = (move: string): string => G.battleStruct.dynamicMoveType || gBattleMoves(move).type;
/** WEATHER_HAS_EFFECT (a function: it reads the current state). */
export const WEATHER_HAS_EFFECT = () => !IsAbilityOnField("ABILITY_CLOUD_NINE") && !IsAbilityOnField("ABILITY_AIR_LOCK");
/** HOLD_EFFECT_CHOICE(holdEffect) */
export const HOLD_EFFECT_CHOICE = (holdEffect: string) =>
  holdEffect === "HOLD_EFFECT_CHOICE_BAND" || holdEffect === "HOLD_EFFECT_CHOICE_SCARF" || holdEffect === "HOLD_EFFECT_CHOICE_SPECS";
/** STATUS1_TOXIC_TURN(num) */
export const STATUS1_TOXIC_TURN = (num: number) => num << 8;

/** gAccuracyStageRatios: stage index 0..12 (6 = neutral). */
export const gAccuracyStageRatios: { dividend: number; divisor: number }[] = [
  [33, 100], [36, 100], [43, 100], [50, 100], [60, 100], [75, 100], [1, 1],
  [133, 100], [166, 100], [2, 1], [233, 100], [133, 50], [3, 1],
].map(([dividend, divisor]) => ({ dividend, divisor }));

// ---------- Not modelled ----------

// Not modelled: Dynamax, Z-moves, raids and Illusion; trainers in Inclement don't use them here.
export const IsDynamaxed = (_battler: number) => false;
export const IsZMove = (_move: string) => false;
export const IsRaidBattle = () => false;
/** GetIllusionMonPtr: always NULL (Illusion is not modelled). */
export const GetIllusionMonPtr = (_battler: number): PartyMon | null => null;

// ---------- Abilities (battle_util.c) ----------

/** IsNeutralizingGasBannedAbility */
const NEUTRALIZING_GAS_BANNED = new Set([
  "MULTITYPE", "ZEN_MODE", "STANCE_CHANGE", "POWER_CONSTRUCT", "SCHOOLING", "RKS_SYSTEM", "SHIELDS_DOWN",
  "COMATOSE", "DISGUISE", "GULP_MISSILE", "ICE_FACE", "AS_ONE_ICE_RIDER", "AS_ONE_SHADOW_RIDER",
].map((a) => "ABILITY_" + a));
export const IsNeutralizingGasBannedAbility = (ability: string) => NEUTRALIZING_GAS_BANNED.has(ability);

/** IsNeutralizingGasOnField */
export function IsNeutralizingGasOnField(): boolean {
  for (let i = 0; i < G.battlersCount; i++) {
    if (IsBattlerAlive(i) && G.battleMons[i].ability === "ABILITY_NEUTRALIZING_GAS" && !(G.statuses3[i] & C.STATUS3_GASTRO_ACID))
      return true;
  }
  return false;
}

/** GetBattlerAbility. The Mold Breaker branch only applies while the attacker is executing its move
 * (gCurrentTurnActionNumber < gBattlersCount); during move selection the counter is past the last action
 * of the previous turn, so Mold Breaker never hides an ability here. */
export function GetBattlerAbility(battler: number): string {
  if (G.statuses3[battler] & C.STATUS3_GASTRO_ACID) return "ABILITY_NONE";
  if (IsNeutralizingGasOnField() && !IsNeutralizingGasBannedAbility(G.battleMons[battler].ability)) return "ABILITY_NONE";
  return G.battleMons[battler].ability;
}

/** IsAbilityOnSide: battler + 1 of the holder, or 0. */
export function IsAbilityOnSide(battler: number, ability: string): number {
  if (IsBattlerAlive(battler) && GetBattlerAbility(battler) === ability) return battler + 1;
  const p = BATTLE_PARTNER(battler);
  if (IsBattlerAlive(p) && GetBattlerAbility(p) === ability) return p + 1;
  return 0;
}
/** IsAbilityOnOpposingSide */
export const IsAbilityOnOpposingSide = (battler: number, ability: string) => IsAbilityOnSide(BATTLE_OPPOSITE(battler), ability);

/** IsAbilityOnField: battler + 1 of the first holder, or 0. */
export function IsAbilityOnField(ability: string): number {
  for (let i = 0; i < G.battlersCount; i++) {
    if (IsBattlerAlive(i) && GetBattlerAbility(i) === ability) return i + 1;
  }
  return 0;
}
/** IsAbilityOnFieldExcept */
export function IsAbilityOnFieldExcept(battler: number, ability: string): number {
  for (let i = 0; i < G.battlersCount; i++) {
    if (i !== battler && IsBattlerAlive(i) && GetBattlerAbility(i) === ability) return i + 1;
  }
  return 0;
}

/** IsAbilityPreventingEscape (B_GHOSTS_ESCAPE and B_SHADOW_TAG_ESCAPE are Gen 7: Ghosts escape, Shadow Tag
 * doesn't trap Shadow Tag). Returns the trapper + 1, or 0. */
export function IsAbilityPreventingEscape(battler: number): number {
  let id: number;
  if (C.B_GHOSTS_ESCAPE >= C.GEN_6 && IS_BATTLER_OF_TYPE(battler, "Ghost")) return 0;
  if ((id = IsAbilityOnOpposingSide(battler, "ABILITY_SHADOW_TAG")) &&
      (C.B_SHADOW_TAG_ESCAPE < C.GEN_4 || GetBattlerAbility(battler) !== "ABILITY_SHADOW_TAG"))
    return id;
  if ((id = IsAbilityOnOpposingSide(battler, "ABILITY_ARENA_TRAP")) && IsBattlerGrounded(battler)) return id;
  if ((id = IsAbilityOnOpposingSide(battler, "ABILITY_MAGNET_PULL")) && IS_BATTLER_OF_TYPE(battler, "Steel")) return id;
  return 0;
}

// Ability ban lists
const abilitySet = (names: string) => new Set(names.split(" ").map((a) => "ABILITY_" + a));
const ROLE_PLAY_BANNED_ATK = abilitySet(
  "MULTITYPE ZEN_MODE STANCE_CHANGE SCHOOLING COMATOSE SHIELDS_DOWN DISGUISE RKS_SYSTEM BATTLE_BOND POWER_CONSTRUCT ICE_FACE GULP_MISSILE");
const ROLE_PLAY_BANNED = abilitySet(
  "TRACE WONDER_GUARD FORECAST FLOWER_GIFT MULTITYPE ILLUSION ZEN_MODE IMPOSTER STANCE_CHANGE POWER_OF_ALCHEMY RECEIVER " +
  "SCHOOLING COMATOSE SHIELDS_DOWN DISGUISE RKS_SYSTEM BATTLE_BOND POWER_CONSTRUCT ICE_FACE HUNGER_SWITCH GULP_MISSILE");
const SKILL_SWAP_BANNED = abilitySet(
  "WONDER_GUARD MULTITYPE ILLUSION STANCE_CHANGE SCHOOLING COMATOSE SHIELDS_DOWN DISGUISE RKS_SYSTEM BATTLE_BOND " +
  "POWER_CONSTRUCT NEUTRALIZING_GAS ICE_FACE HUNGER_SWITCH GULP_MISSILE");
const WORRY_SEED_BANNED = abilitySet(
  "MULTITYPE STANCE_CHANGE SCHOOLING COMATOSE SHIELDS_DOWN DISGUISE RKS_SYSTEM BATTLE_BOND POWER_CONSTRUCT TRUANT ICE_FACE GULP_MISSILE");
const GASTRO_ACID_BANNED = abilitySet(
  "AS_ONE_ICE_RIDER AS_ONE_SHADOW_RIDER BATTLE_BOND COMATOSE DISGUISE GULP_MISSILE ICE_FACE MULTITYPE POWER_CONSTRUCT " +
  "RKS_SYSTEM SCHOOLING SHIELDS_DOWN STANCE_CHANGE ZEN_MODE");
const ENTRAINMENT_BANNED_ATK = abilitySet(
  "TRACE FORECAST FLOWER_GIFT ZEN_MODE ILLUSION IMPOSTER POWER_OF_ALCHEMY RECEIVER DISGUISE POWER_CONSTRUCT " +
  "NEUTRALIZING_GAS ICE_FACE HUNGER_SWITCH GULP_MISSILE");
const ENTRAINMENT_TARGET_BANNED = abilitySet(
  "TRUANT MULTITYPE STANCE_CHANGE SCHOOLING COMATOSE SHIELDS_DOWN DISGUISE RKS_SYSTEM BATTLE_BOND ICE_FACE GULP_MISSILE");
export const IsRolePlayBannedAbilityAtk = (ability: string) => ROLE_PLAY_BANNED_ATK.has(ability);
export const IsRolePlayBannedAbility = (ability: string) => ROLE_PLAY_BANNED.has(ability);
export const IsSkillSwapBannedAbility = (ability: string) => SKILL_SWAP_BANNED.has(ability);
export const IsWorrySeedBannedAbility = (ability: string) => WORRY_SEED_BANNED.has(ability);
export const IsGastroAcidBannedAbility = (ability: string) => GASTRO_ACID_BANNED.has(ability);
export const IsEntrainmentBannedAbilityAttacker = (ability: string) => ENTRAINMENT_BANNED_ATK.has(ability);
export const IsEntrainmentTargetOrSimpleBeamBannedAbility = (ability: string) => ENTRAINMENT_TARGET_BANNED.has(ability);

/** GetMonAbility (pokemon.c): the party mon's ability, already resolved from species + ability slot. */
export const GetMonAbility = (mon: PartyMon): string => mon.ability;

// ---------- Items ----------

/** GetBattlerHoldEffect. Not modelled: the e-Reader Enigma Berry table and the debug hold effects
 * (B_ENABLE_DEBUG is off); the gPotentialItemEffectBattler side effect has no reader in the AI. */
export function GetBattlerHoldEffect(battler: number, checkNegating: boolean): string {
  if (checkNegating) {
    if (G.statuses3[battler] & C.STATUS3_EMBARGO) return "HOLD_EFFECT_NONE";
    if (G.fieldStatuses & C.STATUS_FIELD_MAGIC_ROOM) return "HOLD_EFFECT_NONE";
    if (GetBattlerAbility(battler) === "ABILITY_KLUTZ") return "HOLD_EFFECT_NONE";
  }
  return ItemId_GetHoldEffect(G.battleMons[battler].item);
}
/** GetBattlerHoldEffectParam (no negation check, as in the game). */
export const GetBattlerHoldEffectParam = (battler: number): number => ItemId_GetHoldEffectParam(G.battleMons[battler].item);

/** GetPocketByItemId (item.c): same as ItemId_GetPocket here. */
export const GetPocketByItemId = (item: string) => ItemId_GetPocket(item);

/** GetUsedHeldItem: gBattleStruct->usedHeldItems[partyIndex][side]. */
export const GetUsedHeldItem = (battler: number): string =>
  xbs().usedHeldItems?.[G.battlerPartyIndexes[battler]]?.[GetBattlerSide(battler)] ?? "ITEM_NONE";

/** CanBattlerGetOrLoseItem */
export function CanBattlerGetOrLoseItem(battler: number, itemId: string): boolean {
  const sp = G.battleMons[battler].species;
  const base = baseSpecies(sp);
  const holdEffect = ItemId_GetHoldEffect(itemId);
  if (itemId === "ITEM_ENIGMA_BERRY") return false;
  if (base === "SPECIES_KYOGRE" && itemId === "ITEM_BLUE_ORB") return false;
  if (base === "SPECIES_GROUDON" && itemId === "ITEM_RED_ORB") return false;
  // GetMegaEvolutionSpecies(base species, item) != SPECIES_NONE
  if (holdEffect === "HOLD_EFFECT_MEGA_STONE" && allSpecies[base]?.megas?.[itemId]) return false;
  if (base === "SPECIES_GIRATINA" && itemId === "ITEM_GRISEOUS_ORB") return false;
  if (base === "SPECIES_GENESECT" && holdEffect === "HOLD_EFFECT_DRIVE") return false;
  if (base === "SPECIES_SILVALLY" && holdEffect === "HOLD_EFFECT_MEMORY") return false;
  if (base === "SPECIES_ARCEUS" && holdEffect === "HOLD_EFFECT_PLATE") return false;
  if (holdEffect === "HOLD_EFFECT_Z_CRYSTAL") return false;
  return true;
}

/** CanFling */
export function CanFling(battler: number): boolean {
  const item = G.battleMons[battler].item;
  const itemEffect = ItemId_GetHoldEffect(item);
  if (item === "ITEM_NONE"
    || GetBattlerAbility(battler) === "ABILITY_KLUTZ"
    || G.fieldStatuses & C.STATUS_FIELD_MAGIC_ROOM
    || G.disableStructs[battler].embargoTimer !== 0
    || !CanBattlerGetOrLoseItem(battler, item)
    || itemEffect === "HOLD_EFFECT_GEMS"
    || item === "ITEM_ABILITY_CAPSULE"
    || (ItemId_GetPocket(item) === "POCKET_BERRIES" && IsAbilityOnSide(battler, "ABILITY_UNNERVE"))
    || GetPocketByItemId(item) === "POCKET_POKE_BALLS")
    return false;
  return true;
}

/** IsPinchBerryItemEffect.
 * TODO(port): not defined in the downloaded source (battle_ai_main.c calls it, the definition lives in a file we
 * don't have). This is the usual pokeemerald-expansion list: the stat pinch berries plus Custap and Micle. */
export function IsPinchBerryItemEffect(holdEffect: string): boolean {
  switch (holdEffect) {
    case "HOLD_EFFECT_ATTACK_UP":
    case "HOLD_EFFECT_DEFENSE_UP":
    case "HOLD_EFFECT_SPEED_UP":
    case "HOLD_EFFECT_SP_ATTACK_UP":
    case "HOLD_EFFECT_SP_DEFENSE_UP":
    case "HOLD_EFFECT_CRITICAL_UP":
    case "HOLD_EFFECT_RANDOM_STAT_UP":
    case "HOLD_EFFECT_CUSTAP_BERRY":
    case "HOLD_EFFECT_MICLE_BERRY":
      return true;
  }
  return false;
}

/** gItemEffectTable[item - ITEM_POTION]: the byte table of a usable item's effects (null = none).
 * Not modelled: the Enigma Berry's effect from the save block. */
export function gItemEffectTable(item: string): number[] | null {
  return items[item]?.effect ?? null;
}

const ITEM_EFFECT_ARG_START = 6;

/** GetItemEffectParamOffset (pokemon.c): where the parameter of one effect bit sits in the item's effect bytes
 * (after byte 5, parameters follow in the order of the bits of bytes 4 and 5 that take one). 0 = no parameter. */
export function GetItemEffectParamOffset(item: string, effectByte: number, effectBit: number): number {
  const eff = gItemEffectTable(item);
  if (!eff) return 0;
  let offset = ITEM_EFFECT_ARG_START;
  for (let i = 0; i < ITEM_EFFECT_ARG_START; i++) {
    if (i <= 3) {
      if (i === effectByte) return 0;
    } else if (i === 4) {
      let flags = (eff[4] ?? 0) & ~C.ITEM4_PP_UP & 0xff;
      for (let j = 0; flags; j++) {
        if (flags & 1) {
          if (j === 2 && flags & (C.ITEM4_REVIVE >> 2)) flags &= ~(C.ITEM4_REVIVE >> 2);
          if (j <= 3) {
            if (i === effectByte && flags & effectBit) return offset;
            offset++;
          } else if (j === 7 && i === effectByte) return 0;
        }
        flags >>= 1;
        if (i === effectByte) effectBit >>= 1;
      }
    } else {
      let flags = eff[5] ?? 0;
      for (let j = 0; flags; j++) {
        if (flags & 1) {
          if (j <= 6) {
            if (i === effectByte && flags & effectBit) return offset;
            offset++;
          } else if (i === effectByte) return 0; // Quirk: ITEM5_FRIENDSHIP_HIGH has a parameter but answers 0.
        }
        flags >>= 1;
        if (i === effectByte) effectBit >>= 1;
      }
    }
  }
  return offset;
}

/** HasEnoughHpToEatBerry. Not modelled: gBattleScripting.overrideBerryRequirements (Bug Bite / Pluck / Fling). */
export function HasEnoughHpToEatBerry(battler: number, hpFraction: number, itemId: string): boolean {
  const isBerry = ItemId_GetPocket(itemId) === "POCKET_BERRIES";
  const m = G.battleMons[battler];
  if (m.hp === 0) return false;
  if (isBerry && IsUnnerveAbilityOnOpposingSide(battler)) return false;
  if (m.hp <= idiv(m.maxHP, hpFraction)) return true;
  if (hpFraction <= 4 && GetBattlerAbility(battler) === "ABILITY_GLUTTONY" && isBerry && m.hp <= idiv(m.maxHP, 2)) return true;
  return false;
}
function IsUnnerveAbilityOnOpposingSide(battler: number): boolean {
  return !!(IsAbilityOnOpposingSide(battler, "ABILITY_UNNERVE")
    || IsAbilityOnOpposingSide(battler, "ABILITY_AS_ONE_ICE_RIDER")
    || IsAbilityOnOpposingSide(battler, "ABILITY_AS_ONE_SHADOW_RIDER"));
}

// ---------- Field, grounding, weather ----------

/** IsBattlerGrounded */
export function IsBattlerGrounded(battler: number): boolean {
  const s3 = G.statuses3[battler];
  if (GetBattlerHoldEffect(battler, true) === "HOLD_EFFECT_IRON_BALL") return true;
  if (G.fieldStatuses & C.STATUS_FIELD_GRAVITY) return true;
  if (s3 & C.STATUS3_ROOTED) return true;
  if (s3 & C.STATUS3_SMACKED_DOWN) return true;
  if (s3 & C.STATUS3_TELEKINESIS) return false;
  if (s3 & C.STATUS3_MAGNET_RISE) return false;
  if (GetBattlerHoldEffect(battler, true) === "HOLD_EFFECT_AIR_BALLOON") return false;
  if (GetBattlerAbility(battler) === "ABILITY_LEVITATE") return false;
  if (IS_BATTLER_OF_TYPE(battler, "Flying")) return false;
  return true;
}

/** IsBattlerTerrainAffected */
export function IsBattlerTerrainAffected(battler: number, terrainFlag: number): boolean {
  if (!(G.fieldStatuses & terrainFlag)) return false;
  if (G.statuses3[battler] & C.STATUS3_SEMI_INVULNERABLE) return false;
  return IsBattlerGrounded(battler);
}

/** IsBattlerWeatherAffected: Utility Umbrella blocks rain and sun. */
export function IsBattlerWeatherAffected(battler: number, weatherFlags: number): boolean {
  if (!WEATHER_HAS_EFFECT()) return false;
  if (G.battleWeather & weatherFlags) {
    if (G.battleWeather & (C.WEATHER_SUN_ANY | C.WEATHER_RAIN_ANY) &&
        GetBattlerHoldEffect(battler, true) === "HOLD_EFFECT_UTILITY_UMBRELLA")
      return false;
    return true;
  }
  return false;
}

// ---------- Status protection ----------

/** IsFlowerVeilProtected */
const IsFlowerVeilProtected = (battler: number) => (IS_BATTLER_OF_TYPE(battler, "Grass") ? IsAbilityOnSide(battler, "ABILITY_FLOWER_VEIL") : 0);
/** IsLeafGuardProtected */
const IsLeafGuardProtected = (battler: number) =>
  IsBattlerWeatherAffected(battler, C.WEATHER_SUN_ANY) ? GetBattlerAbility(battler) === "ABILITY_LEAF_GUARD" : false;

/** GetFormIdFromFormSpeciesId: position in the base species' form table (the base form is 0). */
function formId(sp: string): number {
  const base = allSpecies[sp]?.baseSpecies;
  if (!base) return 0;
  const i = allSpecies[base]?.forms?.indexOf(sp) ?? -1;
  return i + 1;
}

/** IsShieldsDownProtected: Minior in Meteor form (form id below Core Red). */
export function IsShieldsDownProtected(battler: number): boolean {
  return GetBattlerAbility(battler) === "ABILITY_SHIELDS_DOWN" &&
    formId(G.battleMons[battler].species) < formId("SPECIES_MINIOR_CORE_RED");
}

/** IsAbilityStatusProtected.
 * Quirk: a misplaced parenthesis passes `battler || ability == Comatose` to IsShieldsDownProtected, so it checks
 * battler 1 (any battler but 0, or a Comatose battler 0) or battler 0, and Comatose itself is never counted. */
export function IsAbilityStatusProtected(battler: number): boolean {
  const shieldsDownArg = battler !== 0 || GetBattlerAbility(battler) === "ABILITY_COMATOSE" ? 1 : 0;
  return !!(IsFlowerVeilProtected(battler) || IsLeafGuardProtected(battler) || IsShieldsDownProtected(shieldsDownArg));
}

/** CanBeFrozen */
export function CanBeFrozen(battler: number): boolean {
  const ability = GetBattlerAbility(battler);
  if (IS_BATTLER_OF_TYPE(battler, "Ice")
    || IsBattlerWeatherAffected(battler, C.WEATHER_SUN_ANY)
    || G.sideStatuses[GetBattlerSide(battler)] & C.SIDE_STATUS_SAFEGUARD
    || ability === "ABILITY_MAGMA_ARMOR"
    || ability === "ABILITY_COMATOSE"
    || G.battleMons[battler].status1 & C.STATUS1_ANY
    || IsAbilityStatusProtected(battler)
    || IsBattlerTerrainAffected(battler, C.STATUS_FIELD_MISTY_TERRAIN))
    return false;
  return true;
}

// ---------- Moves ----------

/** GetBattleMoveSplit (B_PHYSICAL_SPECIAL_SPLIT is past Gen 4: the table's split). gSwapDamageCategory is
 * only set while Photon Geyser / Shell Side Arm execute; FALSE during selection unless the state says so. */
export function GetBattleMoveSplit(move: string): string {
  if (xs().swapDamageCategory) return "SPLIT_PHYSICAL";
  return gBattleMoves(move).split;
}

/** TestMoveFlags */
export const TestMoveFlags = (move: string, flag: string): boolean => moveHasFlag(move, flag);

/** IsMoveMakingContact */
export function IsMoveMakingContact(move: string, battlerAtk: number): boolean {
  if (!moveHasFlag(move, "FLAG_MAKES_CONTACT"))
    return gBattleMoves(move).effect === "EFFECT_SHELL_SIDE_ARM" && !!xs().swapDamageCategory;
  if (GetBattlerAbility(battlerAtk) === "ABILITY_LONG_REACH") return false;
  if (GetBattlerHoldEffect(battlerAtk, true) === "HOLD_EFFECT_PROTECTIVE_PADS") return false;
  return true;
}

/** IsHealBlockPreventingMove */
export function IsHealBlockPreventingMove(battler: number, move: string): boolean {
  if (!(G.statuses3[battler] & C.STATUS3_HEAL_BLOCK)) return false;
  switch (gBattleMoves(move).effect) {
    case "EFFECT_ABSORB":
    case "EFFECT_MORNING_SUN":
    case "EFFECT_MOONLIGHT":
    case "EFFECT_RESTORE_HP":
    case "EFFECT_REST":
    case "EFFECT_ROOST":
    case "EFFECT_HEALING_WISH":
    case "EFFECT_WISH":
    case "EFFECT_DREAM_EATER":
      return true;
  }
  return false;
}

/** IsGravityPreventingMove.
 * Quirk: under Gravity the listed (airborne) moves return FALSE and every other move runs off the end of the
 * function with no return value (undefined behaviour in C). The intent was the reverse. We return FALSE for
 * everything: what the compiled game returns for the other moves depends on leftover register contents.
 * TODO(port): check in game whether Gravity blocks all non-listed moves in CheckMoveLimitations. */
function IsGravityPreventingMove(_move: string): boolean {
  return false;
}

/** IsBelchPreventingMove: Belch needs a berry eaten by this party slot (gBattleStruct->ateBerry; no berry
 * eaten when the state doesn't say). */
function IsBelchPreventingMove(battler: number, move: string): boolean {
  if (gBattleMoves(move).effect !== "EFFECT_BELCH") return false;
  const ate = xbs().ateBerry?.[battler & C.BIT_SIDE] ?? 0;
  return !(ate & gBitTable(G.battlerPartyIndexes[battler]));
}

/** GetImprisonedMovesCount */
export function GetImprisonedMovesCount(battler: number, move: string): number {
  let n = 0;
  const side = GetBattlerSide(battler);
  for (let i = 0; i < G.battlersCount; i++) {
    if (side !== GetBattlerSide(i) && G.statuses3[i] & C.STATUS3_IMPRISONED_OTHERS) {
      if (G.battleMons[i].moves.slice(0, MAX_MON_MOVES).includes(move)) n++;
    }
  }
  return n;
}

const MOVE_LIMITATION_ZEROMOVE = 1 << 0;
const MOVE_LIMITATION_PP = 1 << 1;
const MOVE_LIMITATION_DISABLED = 1 << 2;
const MOVE_LIMITATION_TORMENTED = 1 << 3;
const MOVE_LIMITATION_TAUNT = 1 << 4;
const MOVE_LIMITATION_IMPRISON = 1 << 5;

/** CheckMoveLimitations: bit i set = move slot i can't be selected. */
export function CheckMoveLimitations(battler: number, unusableMoves: number, check: number): number {
  const holdEffect = GetBattlerHoldEffect(battler, true);
  const choiced = xbs().choicedMove?.[battler] ?? "MOVE_NONE";
  const hasChoice = choiced !== "MOVE_NONE" && choiced !== "MOVE_UNAVAILABLE";
  const m = G.battleMons[battler];
  const ds = G.disableStructs[battler];
  for (let i = 0; i < MAX_MON_MOVES; i++) {
    const move = m.moves[i];
    if (move === "MOVE_NONE" && check & MOVE_LIMITATION_ZEROMOVE) unusableMoves |= gBitTable(i);
    else if (m.pp[i] === 0 && check & MOVE_LIMITATION_PP) unusableMoves |= gBitTable(i);
    else if (move === ds.disabledMove && check & MOVE_LIMITATION_DISABLED) unusableMoves |= gBitTable(i);
    else if (move === G.lastMoves[battler] && check & MOVE_LIMITATION_TORMENTED && m.status2 & C.STATUS2_TORMENT)
      unusableMoves |= gBitTable(i);
    else if (ds.tauntTimer && check & MOVE_LIMITATION_TAUNT && gBattleMoves(move).power === 0) unusableMoves |= gBitTable(i);
    else if (GetImprisonedMovesCount(battler, move) && check & MOVE_LIMITATION_IMPRISON) unusableMoves |= gBitTable(i);
    // Encore and the rest ignore `check`.
    else if (ds.encoreTimer && ds.encoredMove !== move) unusableMoves |= gBitTable(i);
    else if (HOLD_EFFECT_CHOICE(holdEffect) && hasChoice && choiced !== move) unusableMoves |= gBitTable(i);
    else if (holdEffect === "HOLD_EFFECT_ASSAULT_VEST" && gBattleMoves(move).power === 0 && move !== "MOVE_ME_FIRST")
      unusableMoves |= gBitTable(i);
    else if (IsGravityPreventingMove(move)) unusableMoves |= gBitTable(i);
    else if (IsHealBlockPreventingMove(battler, move)) unusableMoves |= gBitTable(i);
    else if (IsBelchPreventingMove(battler, move)) unusableMoves |= gBitTable(i);
    else if (ds.throatChopTimer && moveHasFlag(move, "FLAG_SOUND")) unusableMoves |= gBitTable(i);
    // Quirk: Stuff Cheeks checks gActiveBattler's item, not this battler's.
    else if (move === "MOVE_STUFF_CHEEKS" && ItemId_GetPocket(G.battleMons[G.activeBattler].item) !== "POCKET_BERRIES")
      unusableMoves |= gBitTable(i);
    else if (GetBattlerAbility(battler) === "ABILITY_GORILLA_TACTICS" && hasChoice && choiced !== move)
      unusableMoves |= gBitTable(i);
  }
  return toU8(unusableMoves);
}

/** CanUseLastResort: knows 2+ moves and used all the others since switching in. gDisableStructs.usedMoves and
 * gCurrMovePos come from the optional state fields (no moves used / slot 0 when absent). */
export function CanUseLastResort(battler: number): boolean {
  let known = 0;
  let used = 0;
  const usedMoves = xds(battler).usedMoves ?? 0;
  const currMovePos = xs().currMovePos ?? 0;
  for (let i = 0; i < 4; i++) {
    if (G.battleMons[battler].moves[i] !== "MOVE_NONE") known++;
    if (i !== currMovePos && usedMoves & gBitTable(i)) used++;
  }
  return known >= 2 && used >= known - 1;
}

/** sNaturePowerMoves (B_NATURE_POWER_MOVES is Gen 8: the Gen 7+ table). */
const NATURE_POWER_MOVES: Record<string, string> = {
  BATTLE_TERRAIN_GRASS: "MOVE_ENERGY_BALL", BATTLE_TERRAIN_LONG_GRASS: "MOVE_ENERGY_BALL",
  BATTLE_TERRAIN_SAND: "MOVE_EARTH_POWER", BATTLE_TERRAIN_WATER: "MOVE_HYDRO_PUMP", BATTLE_TERRAIN_POND: "MOVE_HYDRO_PUMP",
  BATTLE_TERRAIN_MOUNTAIN: "MOVE_EARTH_POWER", BATTLE_TERRAIN_CAVE: "MOVE_EARTH_POWER",
  BATTLE_TERRAIN_BUILDING: "MOVE_TRI_ATTACK", BATTLE_TERRAIN_PLAIN: "MOVE_TRI_ATTACK", BATTLE_TERRAIN_SNOW: "MOVE_ICE_BEAM",
  BATTLE_TERRAIN_UNDERWATER: "MOVE_HYDRO_PUMP", BATTLE_TERRAIN_SOARING: "MOVE_AIR_SLASH",
  BATTLE_TERRAIN_SKY_PILLAR: "MOVE_AIR_SLASH", BATTLE_TERRAIN_BURIAL_GROUND: "MOVE_SHADOW_BALL",
  BATTLE_TERRAIN_PUDDLE: "MOVE_MUD_BOMB", BATTLE_TERRAIN_MARSH: "MOVE_MUD_BOMB", BATTLE_TERRAIN_SWAMP: "MOVE_MUD_BOMB",
  BATTLE_TERRAIN_ICE: "MOVE_ICE_BEAM", BATTLE_TERRAIN_VOLCANO: "MOVE_LAVA_PLUME",
  BATTLE_TERRAIN_DISTORTION_WORLD: "MOVE_TRI_ATTACK", BATTLE_TERRAIN_SPACE: "MOVE_DRACO_METEOR",
  BATTLE_TERRAIN_ULTRA_SPACE: "MOVE_PSYSHOCK",
};
/** sTerrainToType (B_CAMOUFLAGE_TYPES is Gen 7: mountain and plain are Ground). */
const TERRAIN_TO_TYPE: Record<string, string> = {
  BATTLE_TERRAIN_GRASS: "Grass", BATTLE_TERRAIN_LONG_GRASS: "Grass", BATTLE_TERRAIN_SAND: "Ground",
  BATTLE_TERRAIN_UNDERWATER: "Water", BATTLE_TERRAIN_WATER: "Water", BATTLE_TERRAIN_POND: "Water",
  BATTLE_TERRAIN_CAVE: "Rock", BATTLE_TERRAIN_BUILDING: "Normal", BATTLE_TERRAIN_SOARING: "Flying",
  BATTLE_TERRAIN_SKY_PILLAR: "Flying", BATTLE_TERRAIN_BURIAL_GROUND: "Ghost", BATTLE_TERRAIN_PUDDLE: "Ground",
  BATTLE_TERRAIN_MARSH: "Ground", BATTLE_TERRAIN_SWAMP: "Ground", BATTLE_TERRAIN_SNOW: "Ice", BATTLE_TERRAIN_ICE: "Ice",
  BATTLE_TERRAIN_VOLCANO: "Fire", BATTLE_TERRAIN_DISTORTION_WORLD: "Normal", BATTLE_TERRAIN_SPACE: "Dragon",
  BATTLE_TERRAIN_ULTRA_SPACE: "Psychic", BATTLE_TERRAIN_MOUNTAIN: "Ground", BATTLE_TERRAIN_PLAIN: "Ground",
};
// TODO(port): gBattleTerrain depends on the map tile the battle starts on; the state doesn't carry it, so it
// defaults to a building (Tri Attack / Normal) unless G.battleTerrain is set.
const battleTerrain = () => xs().battleTerrain ?? "BATTLE_TERRAIN_BUILDING";

/** GetNaturePowerMove. Quirk: the "table is empty" fallback compares the table's address with 0, so it never
 * triggers. */
export function GetNaturePowerMove(): string {
  if (G.fieldStatuses & C.STATUS_FIELD_MISTY_TERRAIN) return "MOVE_MOONBLAST";
  if (G.fieldStatuses & C.STATUS_FIELD_ELECTRIC_TERRAIN) return "MOVE_THUNDERBOLT";
  if (G.fieldStatuses & C.STATUS_FIELD_GRASSY_TERRAIN) return "MOVE_ENERGY_BALL";
  if (G.fieldStatuses & C.STATUS_FIELD_PSYCHIC_TERRAIN) return "MOVE_PSYCHIC";
  return NATURE_POWER_MOVES[battleTerrain()] ?? "MOVE_NONE";
}

/** CanCamouflage: fails when the user already has the terrain's type. */
export const CanCamouflage = (battler: number): boolean => !IS_BATTLER_OF_TYPE(battler, TERRAIN_TO_TYPE[battleTerrain()] ?? "Normal");

/** sTelekinesisBanList (the expansion forms are in: POKEMON_EXPANSION is defined). */
const TELEKINESIS_BANNED = new Set(["SPECIES_DIGLETT", "SPECIES_DUGTRIO", "SPECIES_DIGLETT_ALOLAN", "SPECIES_DUGTRIO_ALOLAN",
  "SPECIES_SANDYGAST", "SPECIES_PALOSSAND", "SPECIES_GENGAR_MEGA"]);
export const IsTelekinesisBannedSpecies = (species: string) => TELEKINESIS_BANNED.has(species);

/** DoesSubstituteBlockMove (B_SOUND_SUBSTITUTE is Gen 7: sound moves go through). */
export function DoesSubstituteBlockMove(battlerAtk: number, battlerDef: number, move: string): boolean {
  if (!(G.battleMons[battlerDef].status2 & C.STATUS2_SUBSTITUTE)) return false;
  if (moveHasFlag(move, "FLAG_SOUND") && C.B_SOUND_SUBSTITUTE >= C.GEN_6) return false;
  if (GetBattlerAbility(battlerAtk) === "ABILITY_INFILTRATOR") return false;
  if (moveHasFlag(move, "FLAG_HIT_IN_SUBSTITUTE")) return false;
  return true;
}

// ---------- Type, priority, speed (battle_main.c) ----------

/** HOLD_EFFECT_* numbers used by EFFECT_CHANGE_TYPE_ON_ITEM's move argument (include/constants/hold_effects.h). */
const HOLD_EFFECT_BY_ID: Record<number, string> = { 107: "HOLD_EFFECT_PLATE", 120: "HOLD_EFFECT_DRIVE", 158: "HOLD_EFFECT_MEMORY" };
const holdEffectArg = (arg: number | string) => (typeof arg === "number" ? HOLD_EFFECT_BY_ID[arg] ?? String(arg) : arg);

/** SetTypeBeforeUsingMove: sets G.battleStruct.dynamicMoveType ("" = the move's own type).
 * Not modelled: gBattleStruct->ateBoost and the gem flags in gSpecialStatuses (only the damage formula reads
 * them, and the engine works those out itself). */
export function SetTypeBeforeUsingMove(move: string, battlerAtk: number): void {
  const holdEffect = GetBattlerHoldEffect(battlerAtk, true);
  const bs = G.battleStruct;
  const mv = gBattleMoves(move);
  const m = G.battleMons[battlerAtk];
  if (move === "MOVE_STRUGGLE") return;
  bs.dynamicMoveType = "";

  if (mv.effect === "EFFECT_WEATHER_BALL") {
    if (WEATHER_HAS_EFFECT()) {
      const w = G.battleWeather;
      if (w & C.WEATHER_RAIN_ANY && holdEffect !== "HOLD_EFFECT_UTILITY_UMBRELLA") bs.dynamicMoveType = "Water";
      else if (w & C.WEATHER_SANDSTORM_ANY) bs.dynamicMoveType = "Rock";
      else if (w & C.WEATHER_SUN_ANY && holdEffect !== "HOLD_EFFECT_UTILITY_UMBRELLA") bs.dynamicMoveType = "Fire";
      else if (w & C.WEATHER_HAIL_ANY) bs.dynamicMoveType = "Ice";
      else bs.dynamicMoveType = "Normal";
    }
  } else if (mv.effect === "EFFECT_HIDDEN_POWER") {
    const iv = m.ivs;
    const bits = (iv.hp & 1) | ((iv.atk & 1) << 1) | ((iv.def & 1) << 2) | ((iv.spe & 1) << 3) |
      ((iv.spa & 1) << 4) | ((iv.spd & 1) << 5);
    let t = idiv(15 * bits, 63) + 1;
    if (t >= TYPES.indexOf("Mystery")) t++;
    bs.dynamicMoveType = typeName(t);
  } else if (mv.effect === "EFFECT_CHANGE_TYPE_ON_ITEM") {
    if (holdEffect === holdEffectArg(mv.argument)) bs.dynamicMoveType = typeName(ItemId_GetSecondaryId(m.item));
  } else if (mv.effect === "EFFECT_REVELATION_DANCE") {
    if (m.type1 !== "Mystery") bs.dynamicMoveType = m.type1;
    else if (m.type2 !== "Mystery") bs.dynamicMoveType = m.type2;
    else if (m.type3 !== "Mystery") bs.dynamicMoveType = m.type3;
  } else if (mv.effect === "EFFECT_NATURAL_GIFT") {
    // The game stores this type without the "set" flag, so a Normal-type berry reads as "no dynamic type";
    // Natural Gift is Normal itself, so the result is the same.
    if (ItemId_GetPocket(m.item) === "POCKET_BERRIES") {
      const t = items[m.item]?.naturalGift?.type ?? "Normal";
      bs.dynamicMoveType = t === "Normal" ? "" : t;
    }
  } else if (mv.effect === "EFFECT_TERRAIN_PULSE") {
    if (IsBattlerTerrainAffected(battlerAtk, C.STATUS_FIELD_TERRAIN_ANY)) {
      const f = G.fieldStatuses;
      if (f & C.STATUS_FIELD_ELECTRIC_TERRAIN) bs.dynamicMoveType = "Electric";
      else if (f & C.STATUS_FIELD_GRASSY_TERRAIN) bs.dynamicMoveType = "Grass";
      else if (f & C.STATUS_FIELD_MISTY_TERRAIN) bs.dynamicMoveType = "Fairy";
      else if (f & C.STATUS_FIELD_PSYCHIC_TERRAIN) bs.dynamicMoveType = "Psychic";
      else bs.dynamicMoveType = "Normal";
    }
  }

  const ability = GetBattlerAbility(battlerAtk);
  const moveType = GET_MOVE_TYPE(move);
  const notTypeSetting = mv.effect !== "EFFECT_HIDDEN_POWER" && mv.effect !== "EFFECT_WEATHER_BALL";
  const ateTypes: Record<string, string> = {
    ABILITY_PIXILATE: "Fairy", ABILITY_REFRIGERATE: "Ice", ABILITY_AERILATE: "Flying", ABILITY_GALVANIZE: "Electric",
  };
  if ((G.fieldStatuses & C.STATUS_FIELD_ION_DELUGE && moveType === "Normal") || G.statuses4[battlerAtk] & C.STATUS4_ELECTRIFIED) {
    bs.dynamicMoveType = "Electric";
  } else if (mv.type === "Normal" && notTypeSetting && mv.effect !== "EFFECT_CHANGE_TYPE_ON_ITEM" &&
             mv.effect !== "EFFECT_NATURAL_GIFT" && ateTypes[ability]) {
    bs.dynamicMoveType = ateTypes[ability];
  } else if (mv.type !== "Normal" && notTypeSetting && ability === "ABILITY_NORMALIZE") {
    bs.dynamicMoveType = "Normal";
  } else if (mv.flags.has("FLAG_SOUND") && ability === "ABILITY_LIQUID_VOICE") {
    bs.dynamicMoveType = "Water";
  } else if (mv.flags.has("FLAG_SOUND") && ability === "ABILITY_SAND_SONG") {
    bs.dynamicMoveType = "Ground";
  } else if (G.statuses4[battlerAtk] & C.STATUS4_PLASMA_FISTS && moveType === "Normal") {
    bs.dynamicMoveType = "Electric";
  } else if (move === "MOVE_AURA_WHEEL" && m.species === "SPECIES_MORPEKO_HANGRY") {
    bs.dynamicMoveType = "Dark";
  }
}

const TRIAGE_EFFECTS = new Set(["EFFECT_RESTORE_HP", "EFFECT_REST", "EFFECT_MORNING_SUN", "EFFECT_MOONLIGHT",
  "EFFECT_SYNTHESIS", "EFFECT_HEAL_PULSE", "EFFECT_HEALING_WISH", "EFFECT_SWALLOW", "EFFECT_WISH", "EFFECT_SOFTBOILED",
  "EFFECT_ABSORB", "EFFECT_ROOST"]);

/** GetMovePriority (B_GALE_WINGS is Gen 6: no full-HP requirement). Not modelled: the pranksterElevated flag it
 * sets in gProtectStructs (read by the move's execution, not by the AI). */
export function GetMovePriority(battler: number, move: string): number {
  const mv = gBattleMoves(move);
  let priority = mv.priority;
  const ability = GetBattlerAbility(battler);
  if (ability === "ABILITY_GALE_WINGS" && mv.type === "Flying" &&
      (C.B_GALE_WINGS <= C.GEN_6 || G.battleMons[battler].hp === G.battleMons[battler].maxHP)) {
    priority++;
  } else if (ability === "ABILITY_PRANKSTER" && IS_MOVE_STATUS(move)) {
    priority++;
  } else if (mv.effect === "EFFECT_GRASSY_GLIDE" && G.fieldStatuses & C.STATUS_FIELD_GRASSY_TERRAIN && IsBattlerGrounded(battler)) {
    priority++;
  } else if (ability === "ABILITY_TRIAGE") {
    if (TRIAGE_EFFECTS.has(mv.effect)) priority += 3;
  } else if (ability === "ABILITY_BLITZ_BOXER" && mv.flags.has("FLAG_IRON_FIST_BOOST")) {
    priority++;
  }
  return priority;
}

/** GetChosenMovePriority. Not modelled: gProtectStructs.noValidMoves (Struggle). */
function GetChosenMovePriority(battler: number): number {
  return GetMovePriority(battler, G.battleMons[battler].moves[G.battleStruct.chosenMovePositions[battler]] ?? "MOVE_NONE");
}

/** The engine's view of gBattleWeather. */
function weatherFlags() {
  const w = G.battleWeather;
  return {
    rainAny: !!(w & C.WEATHER_RAIN_ANY), sunAny: !!(w & C.WEATHER_SUN_ANY),
    sandAny: !!(w & C.WEATHER_SANDSTORM_ANY), hailAny: !!(w & C.WEATHER_HAIL_ANY),
  };
}

/** GetBattlerTotalSpeedStat: the engine's speedStat is the same port of this function. */
export function GetBattlerTotalSpeedStat(battler: number): number {
  return speedStat(
    engineBattler(battler),
    { tailwind: !!(G.sideStatuses[GetBattlerSide(battler)] & C.SIDE_STATUS_TAILWIND) },
    GetBattlerAbility(battler),
    GetBattlerHoldEffect(battler, true),
    WEATHER_HAS_EFFECT(),
    weatherFlags(),
    G.fieldStatuses & C.STATUS_FIELD_ELECTRIC_TERRAIN ? "electric" : "none",
  );
}

/** gRandomTurnNumber < threshold. gRandomTurnNumber is one Random() drawn when the turn starts, so every
 * check of the same threshold within a run gets the same answer. */
function randomTurnNumberBelow(threshold: number): boolean {
  const cache = turnCache().randomTurnBelow;
  let r = cache.get(threshold);
  if (r === undefined) {
    r = G.rng.below(65536, threshold);
    cache.set(threshold, r);
  }
  return r;
}

/** Quick Draw / Quick Claw / Custap checks of GetWhoStrikesFirst for one battler; sets the turn flags. */
function strikesFirstFlags(battler: number, holdEffect: string, ignoreChosenMoves: boolean): void {
  const t = turnCache();
  if (!ignoreChosenMoves && GetBattlerAbility(battler) === "ABILITY_QUICK_DRAW" &&
      !IS_MOVE_STATUS(G.chosenMoveByBattler[battler]) && G.rng.below(100, 30))
    t.quickDraw[battler] = true;
  if (!t.quickDraw[battler] &&
      ((holdEffect === "HOLD_EFFECT_QUICK_CLAW" && randomTurnNumberBelow(idiv(0xffff * GetBattlerHoldEffectParam(battler), 100))) ||
       (!IsAbilityOnOpposingSide(battler, "ABILITY_UNNERVE") && holdEffect === "HOLD_EFFECT_CUSTAP_BERRY" &&
        HasEnoughHpToEatBerry(battler, 4, G.battleMons[battler].item))))
    t.usedCustapBerry[battler] = true;
}

/** GetWhoStrikesFirst: 0 = battler1 first, 1 = battler2 first, 2 = speed tie (half the ties).
 * Quirk: on a speed tie Random() & 1 picks 2 ("neither") half the time; the other half battler1 goes first
 * (second under Trick Room). Callers compare with 0 or 1, so a tie reads as "not first" and "not second".
 * Quirk: the Quick Claw / Custap / Quick Draw flags are set in gProtectStructs and never cleared here, so once
 * set they hold for the rest of the turn's AI checks. */
export function GetWhoStrikesFirst(battler1: number, battler2: number, ignoreChosenMoves: boolean): number {
  const t = turnCache();
  const speed1 = GetBattlerTotalSpeedStat(battler1);
  const hold1 = GetBattlerHoldEffect(battler1, true);
  strikesFirstFlags(battler1, hold1, ignoreChosenMoves);
  const speed2 = GetBattlerTotalSpeedStat(battler2);
  const hold2 = GetBattlerHoldEffect(battler2, true);
  strikesFirstFlags(battler2, hold2, ignoreChosenMoves);

  let priority1 = 0;
  let priority2 = 0;
  if (!ignoreChosenMoves) {
    const actions = xs().chosenActionByBattler;
    if ((actions?.[battler1] ?? C.B_ACTION_USE_MOVE) === C.B_ACTION_USE_MOVE) priority1 = GetChosenMovePriority(battler1);
    if ((actions?.[battler2] ?? C.B_ACTION_USE_MOVE) === C.B_ACTION_USE_MOVE) priority2 = GetChosenMovePriority(battler2);
  }

  if (priority1 === priority2) {
    const qd1 = t.quickDraw[battler1], qd2 = t.quickDraw[battler2];
    const cu1 = t.usedCustapBerry[battler1], cu2 = t.usedCustapBerry[battler2];
    if (qd1 && !qd2) return 0;
    if (!qd1 && qd2) return 1;
    if (cu1 && !cu2) return 0;
    if (cu2 && !cu1) return 1;
    if (hold1 === "HOLD_EFFECT_LAGGING_TAIL" && hold2 !== "HOLD_EFFECT_LAGGING_TAIL") return 1;
    if (hold2 === "HOLD_EFFECT_LAGGING_TAIL" && hold1 !== "HOLD_EFFECT_LAGGING_TAIL") return 0;
    if (GetBattlerAbility(battler1) === "ABILITY_STALL" && GetBattlerAbility(battler2) !== "ABILITY_STALL") return 1;
    if (GetBattlerAbility(battler2) === "ABILITY_STALL" && GetBattlerAbility(battler1) !== "ABILITY_STALL") return 0;
    const trickRoom = !!(G.fieldStatuses & C.STATUS_FIELD_TRICK_ROOM);
    if (speed1 === speed2 && G.rng.below(2, 1)) return 2;
    if (speed1 < speed2) return trickRoom ? 0 : 1;
    return trickRoom ? 1 : 0;
  }
  return priority1 < priority2 ? 1 : 0;
}

/** GetBattlerTurnOrderNum: the battler's place in gBattlerByTurnOrder.
 * During move selection there is no order for this turn: the game reads the order left over from the previous
 * turn (at battle start, the switch-in order, which is by speed). When the state carries that order
 * (G.battlerByTurnOrder) we use it; otherwise we use the order speed alone gives: faster first (slower first
 * under Trick Room), ties by battler id, no priority and no random tie-break (unlike GetWhoStrikesFirst, this
 * must not consume random numbers: the game reads a stored array). */
export function GetBattlerTurnOrderNum(battler: number): number {
  let order = xs().battlerByTurnOrder;
  if (!order) {
    const ids = Array.from({ length: G.battlersCount }, (_, i) => i);
    const speeds = ids.map((i) => GetBattlerTotalSpeedStat(i));
    const trickRoom = !!(G.fieldStatuses & C.STATUS_FIELD_TRICK_ROOM);
    order = ids.sort((a, b) => (trickRoom ? speeds[a] - speeds[b] : speeds[b] - speeds[a]) || a - b);
  }
  let i = 0;
  for (; i < G.battlersCount; i++) if (order[i] === battler) break;
  return i;
}

/** SetRandomTarget: singles, the opposing battler; doubles, a random foe (the other one if that one is down). */
export function SetRandomTarget(battler: number): number {
  const targets = [[C.B_POSITION_OPPONENT_LEFT, C.B_POSITION_OPPONENT_RIGHT], [C.B_POSITION_PLAYER_LEFT, C.B_POSITION_PLAYER_RIGHT]];
  if (G.battleTypeFlags & C.BATTLE_TYPE_DOUBLE) {
    let target = targets[GetBattlerSide(battler)][G.rng.mod(2)];
    if (!IsBattlerAlive(target)) target ^= C.BIT_FLANK;
    return target;
  }
  return targets[GetBattlerSide(battler)][0];
}

// ---------- Crits (battle_script_commands.c) ----------

/** sCriticalHitChance (B_CRIT_CHANCE is Gen 7). */
const CRITICAL_HIT_CHANCE = [24, 8, 2, 1, 1];

/** CalcCritChanceStage: -1 = can't crit, -2 = always crits, else the stage 0..4.
 * Quirk: the abilities, Focus Energy, Chansey's species and the high-crit flag are read from gBattlerAttacker,
 * gBattlerTarget and gCurrentMove, not from the parameters; the item and Laser Focus use battlerAtk.
 * Quirk: Lucky Chant is looked up as gSideStatuses[battlerDef] (a battler id used as a side): battler 0 reads the
 * player's side, 1 the opponent's, and 2 / 3 read past the array (treated as no Lucky Chant). */
export function CalcCritChanceStage(battlerAtk: number, battlerDef: number, move: string, _recordAbility: boolean): number {
  const atkG = G.battlerAttacker;
  const abilityAtk = GetBattlerAbility(atkG);
  const abilityDef = GetBattlerAbility(G.battlerTarget);
  const holdEffectAtk = GetBattlerHoldEffect(battlerAtk, true);
  const leek = holdEffectAtk === "HOLD_EFFECT_LEEK" &&
    (baseSpecies(G.battleMons[battlerAtk].species) === "SPECIES_FARFETCHD" || G.battleMons[battlerAtk].species === "SPECIES_SIRFETCHD");
  const highCrit = moveHasFlag(G.currentMove, "FLAG_HIGH_CRIT");

  if ((G.sideStatuses[battlerDef] ?? 0) & C.SIDE_STATUS_LUCKY_CHANT || G.statuses3[atkG] & C.STATUS3_CANT_SCORE_A_CRIT) return -1;
  if (abilityDef === "ABILITY_BATTLE_ARMOR" || abilityDef === "ABILITY_SHELL_ARMOR") return -1;
  if (G.statuses3[battlerAtk] & C.STATUS3_LASER_FOCUS
    || gBattleMoves(move).effect === "EFFECT_ALWAYS_CRIT"
    || (abilityAtk === "ABILITY_MERCILESS" && G.battleMons[battlerDef].status1 & C.STATUS1_PSN_ANY)
    || move === "MOVE_SURGING_STRIKES"
    || (C.B_LEEK_ALWAYS_CRIT >= C.GEN_6 && highCrit && leek))
    return -2;
  let stage = 2 * Number((G.battleMons[atkG].status2 & C.STATUS2_FOCUS_ENERGY) !== 0)
    + Number(highCrit)
    + Number(holdEffectAtk === "HOLD_EFFECT_SCOPE_LENS")
    + 2 * Number(holdEffectAtk === "HOLD_EFFECT_LUCKY_PUNCH" && G.battleMons[atkG].species === "SPECIES_CHANSEY")
    + 2 * Number(leek)
    + Number(abilityAtk === "ABILITY_SUPER_LUCK");
  if (stage >= CRITICAL_HIT_CHANCE.length) stage = CRITICAL_HIT_CHANCE.length - 1;
  return stage;
}

/** GetInverseCritChance: N for a 1-in-N crit, -1 when the stage is negative (never or always crits). */
export function GetInverseCritChance(battlerAtk: number, battlerDef: number, move: string): number {
  const i = CalcCritChanceStage(battlerAtk, battlerDef, move, false);
  return i < 0 ? -1 : CRITICAL_HIT_CHANCE[i];
}

// ---------- Type effectiveness (battle_util.c) ----------

/** GetTypeModifier: the type chart as a 4.12 modifier; the inverse one when FlagGet(B_FLAG_INVERSE_BATTLE). */
export const GetTypeModifier = (atkType: string, defType: string): number => uq(typeChartFor(G.inverseBattle)[atkType]?.[defType] ?? 1);

/** MulByTypeEffectiveness. Not modelled: RecordItemEffectBattle / RecordAbilityBattle (AI history). */
function MulByTypeEffectiveness(modifier: number, move: string, moveType: string, battlerDef: number, defType: string,
  battlerAtk: number): number {
  let mod = GetTypeModifier(moveType, defType);
  const fightOrNormal = moveType === "Fighting" || moveType === "Normal";
  if (mod === 0 && GetBattlerHoldEffect(battlerDef, true) === "HOLD_EFFECT_RING_TARGET") mod = uq(1);
  else if (fightOrNormal && defType === "Ghost" && G.battleMons[battlerDef].status2 & C.STATUS2_FORESIGHT && mod === 0) mod = uq(1);
  else if (fightOrNormal && defType === "Ghost" && GetBattlerAbility(battlerAtk) === "ABILITY_SCRAPPY" && mod === 0) mod = uq(1);

  if (moveType === "Psychic" && defType === "Dark" && G.statuses3[battlerDef] & C.STATUS3_MIRACLE_EYED && mod === 0) mod = uq(1);
  if (gBattleMoves(move).effect === "EFFECT_FREEZE_DRY" && defType === "Water") mod = uq(2);
  if (moveType === "Ground" && defType === "Flying" && IsBattlerGrounded(battlerDef) && mod === 0) mod = uq(1);
  if (moveType === "Fire" && G.disableStructs[battlerDef].tarShot) mod = uq(2);
  if (WEATHER_HAS_EFFECT() && G.battleWeather & C.WEATHER_STRONG_WINDS && defType === "Flying" && mod >= uq(2)) mod = uq(1);
  return mulModifier(modifier, mod);
}

/** UpdateMoveResultFlags */
function UpdateMoveResultFlags(modifier: number): void {
  const NVE = C.MOVE_RESULT_NOT_VERY_EFFECTIVE, SE = C.MOVE_RESULT_SUPER_EFFECTIVE, NA = C.MOVE_RESULT_DOESNT_AFFECT_FOE;
  if (modifier === 0) G.moveResultFlags = (G.moveResultFlags | NA) & ~(NVE | SE);
  else if (modifier === uq(1)) G.moveResultFlags &= ~(NVE | SE | NA);
  else if (modifier > uq(1)) G.moveResultFlags = (G.moveResultFlags | SE) & ~(NVE | NA);
  else G.moveResultFlags = (G.moveResultFlags | NVE) & ~(SE | NA);
}

/** CalcTypeEffectivenessMultiplierInternal. Not modelled with recordAbilities: the Levitate / Wonder Guard
 * miss messages and gLastLandedMoves reset (battle-script side effects). */
function CalcTypeEffectivenessMultiplierInternal(move: string, moveType: string, battlerAtk: number, battlerDef: number,
  modifier: number): number {
  const d = G.battleMons[battlerDef];
  modifier = MulByTypeEffectiveness(modifier, move, moveType, battlerDef, d.type1, battlerAtk);
  if (d.type2 !== d.type1) modifier = MulByTypeEffectiveness(modifier, move, moveType, battlerDef, d.type2, battlerAtk);
  if (d.type3 !== "Mystery" && d.type3 !== d.type2 && d.type3 !== d.type1)
    modifier = MulByTypeEffectiveness(modifier, move, moveType, battlerDef, d.type3, battlerAtk);

  const ignoresTypeIfFlying = moveHasFlag(move, "FLAG_DMG_UNGROUNDED_IGNORE_TYPE_IF_FLYING");
  if (moveType === "Ground" && !IsBattlerGrounded(battlerDef) && !ignoresTypeIfFlying) modifier = 0;
  // Thousand Arrows: neutral on an airborne Flying type.
  if (!IsBattlerGrounded(battlerDef) && ignoresTypeIfFlying && IS_BATTLER_OF_TYPE(battlerDef, "Flying")) modifier = uq(1);

  const defAbility = GetBattlerAbility(battlerDef);
  if (((defAbility === "ABILITY_WONDER_GUARD" && modifier <= uq(1)) ||
       (defAbility === "ABILITY_TELEPATHY" && battlerDef === BATTLE_PARTNER(battlerAtk))) && gBattleMoves(move).power)
    modifier = 0;
  return modifier;
}

/** CalcTypeEffectivenessMultiplier: UQ_4_12 modifier (4096 = neutral). */
export function CalcTypeEffectivenessMultiplier(move: string, moveType: string, battlerAtk: number, battlerDef: number,
  recordAbilities: boolean): number {
  let modifier = uq(1);
  if (move !== "MOVE_STRUGGLE" && moveType !== "Mystery") {
    modifier = CalcTypeEffectivenessMultiplierInternal(move, moveType, battlerAtk, battlerDef, modifier);
    const mv = gBattleMoves(move);
    if (mv.effect === "EFFECT_TWO_TYPED_MOVE")
      modifier = CalcTypeEffectivenessMultiplierInternal(move, typeof mv.argument === "number" ? typeName(mv.argument) : mv.argument,
        battlerAtk, battlerDef, modifier);
  }
  if (recordAbilities) UpdateMoveResultFlags(modifier);
  return modifier;
}

/** CalcPartyMonTypeEffectivenessMultiplier: a party mon's types and ability against the move's own type.
 * Quirk: the shared helper is called with battler 0 as both attacker and defender, so Ring Target, Foresight,
 * Miracle Eye, grounding, Tar Shot and Scrappy are those of whatever is in battler slot 0.
 * Quirk: it always updates gMoveResultFlags. */
export function CalcPartyMonTypeEffectivenessMultiplier(move: string, speciesDef: string, abilityDef: string): number {
  let modifier = uq(1);
  const moveType = gBattleMoves(move).type;
  if (move !== "MOVE_STRUGGLE" && moveType !== "Mystery") {
    const b = gBaseStats(speciesDef);
    modifier = MulByTypeEffectiveness(modifier, move, moveType, 0, b.type1, 0);
    if (b.type2 !== b.type1) modifier = MulByTypeEffectiveness(modifier, move, moveType, 0, b.type2, 0);
    if (moveType === "Ground" && abilityDef === "ABILITY_LEVITATE" && !(G.fieldStatuses & C.STATUS_FIELD_GRAVITY)) modifier = 0;
    if (abilityDef === "ABILITY_WONDER_GUARD" && modifier <= uq(1) && gBattleMoves(move).power) modifier = 0;
  }
  UpdateMoveResultFlags(modifier);
  return modifier;
}

/** GetStealthHazardDamage: hazardType is a type name (the AI passes Stealth Rock's type). Only type1 and type2
 * count. */
export function GetStealthHazardDamage(hazardType: string, battler: number): number {
  const m = G.battleMons[battler];
  let modifier = uq(1);
  modifier = mulModifier(modifier, GetTypeModifier(hazardType, m.type1));
  if (m.type2 !== m.type1) modifier = mulModifier(modifier, GetTypeModifier(hazardType, m.type2));
  const divisor: Record<number, number> = { [uq(0.25)]: 32, [uq(0.5)]: 16, [uq(1)]: 8, [uq(2)]: 4, [uq(4)]: 2 };
  const d = divisor[modifier];
  if (!d) return 0;
  return Math.max(1, idiv(m.maxHP, d));
}

// ---------- Weight ----------

/** GetBattlerWeight (hectograms). */
export function GetBattlerWeight(battler: number): number {
  return weightOf(G.battleMons[battler].species, GetBattlerAbility(battler), GetBattlerHoldEffect(battler, true), battler);
}
function weightOf(species: string, ability: string, holdEffect: string, battler: number): number {
  let weight = gBaseStats(species).weight;
  if (ability === "ABILITY_HEAVY_METAL") weight *= 2;
  else if (ability === "ABILITY_LIGHT_METAL") weight = idiv(weight, 2);
  if (holdEffect === "HOLD_EFFECT_FLOAT_STONE") weight = idiv(weight, 2);
  for (let i = 0; i < G.disableStructs[battler].autotomizeCount; i++) {
    if (weight > 1000) weight -= 1000;
    else {
      weight = 1;
      break;
    }
  }
  return weight === 0 ? 1 : weight;
}
/** GetSpeciesWeight(species, ability, holdEffect, battler, checkNegating). Not in the source we have (only
 * commented-out AI code calls it); same rules as GetBattlerWeight with the given ability and hold effect. */
export const GetSpeciesWeight = (species: string, ability: string, holdEffect: string, battler: number, _checkNegating: boolean) =>
  weightOf(species, ability, holdEffect, battler);

// ---------- Party (battle_util.c, pokemon.c) ----------

/** GetBattlerPartyData: the battler's party mon. */
export const GetBattlerPartyData = (battler: number): PartyMon => partyOf(battler)[G.battlerPartyIndexes[battler]];

/** MON_MALE / MON_FEMALE / MON_GENDERLESS → "M" / "F" / "N". */
export type Gender = "M" | "F" | "N";
/** GetGenderFromSpeciesAndPersonality. The state stores each battler's gender; when a battler on the field matches
 * this species and personality we return its stored gender (so states need not invent personalities). Otherwise
 * the game's rule: female when the species' female threshold is above the personality's low byte. */
export function GetGenderFromSpeciesAndPersonality(species: string, personality: number): Gender {
  for (const m of G.battleMons) if (m.species === species && m.personality === personality && m.hp > 0) return m.gender;
  const ratio = allSpecies[species]?.genderRatio;
  if (ratio === null || ratio === undefined) return "N";
  if (ratio === 0) return "M";
  if (ratio === 100) return "F";
  const threshold = Math.min(254, Math.trunc((ratio * 255) / 100)); // PERCENT_FEMALE
  return threshold > (personality & 0xff) ? "F" : "M";
}

/** PokemonToBattleMon: overwrites dst (a G.battleMons entry) with a party mon fresh out of the ball: types from
 * the species, no third type, neutral stat stages, no status2. Everything else of the battler slot (statuses3,
 * disable struct...) is left as it was, as in the game. */
export function PokemonToBattleMon(src: PartyMon, dst: BattleMon): void {
  const b = gBaseStats(src.species);
  dst.moves = src.moves.slice(0, MAX_MON_MOVES);
  dst.pp = src.pp.slice(0, MAX_MON_MOVES);
  dst.species = src.species;
  dst.item = src.heldItem;
  dst.friendship = src.friendship;
  dst.ivs = { ...src.ivs };
  dst.personality = 0; // PartyMon doesn't carry it; gender is copied instead
  dst.gender = src.gender;
  dst.status1 = src.status;
  dst.level = src.level;
  dst.hp = src.hp;
  dst.maxHP = src.maxHP;
  dst.attack = src.stats.atk;
  dst.defense = src.stats.def;
  dst.speed = src.stats.spe;
  dst.spAttack = src.stats.spa;
  dst.spDefense = src.stats.spd;
  dst.type1 = b.type1;
  dst.type2 = b.type2;
  dst.type3 = "Mystery";
  dst.ability = src.ability;
  dst.statStages = Array(8).fill(6);
  dst.status2 = 0;
}

// ---------- Damage: adapter to the engine ----------

/** status1 bits → the engine's status. */
function engineStatus(status1: number): Status {
  if (status1 & C.STATUS1_SLEEP) return "slp";
  if (status1 & C.STATUS1_TOXIC_POISON) return "tox";
  if (status1 & C.STATUS1_POISON) return "psn";
  if (status1 & C.STATUS1_BURN) return "brn";
  if (status1 & C.STATUS1_FREEZE) return "frz";
  if (status1 & C.STATUS1_PARALYSIS) return "par";
  return "none";
}

/** A battler slot of G as the engine's Battler. */
export function engineBattler(b: number): Battler {
  const m = G.battleMons[b];
  const s2 = m.status2, s3 = G.statuses3[b], ds = G.disableStructs[b], rf = G.resourceFlags[b];
  const st = (i: number) => (m.statStages[i] ?? 6) - 6;
  return {
    species: m.species,
    level: m.level,
    stats: { hp: m.maxHP, atk: m.attack, def: m.defense, spa: m.spAttack, spd: m.spDefense, spe: m.speed },
    hp: m.hp,
    ability: m.ability,
    item: m.item === "ITEM_NONE" ? null : m.item,
    status: engineStatus(m.status1),
    stages: { atk: st(1), def: st(2), spe: st(STAT_SPEED), spa: st(4), spd: st(5), acc: st(6), eva: st(7) },
    types: [m.type1, m.type2],
    ...(m.type3 !== "Mystery" ? { type3: m.type3 } : {}),
    gender: m.gender,
    ivs: m.ivs,
    friendship: m.friendship,
    flashFire: !!(rf & C.RESOURCE_FLAG_FLASH_FIRE),
    charged: !!(s3 & C.STATUS3_CHARGED_UP),
    defenseCurl: !!(s2 & C.STATUS2_DEFENSE_CURL),
    minimized: !!(s3 & C.STATUS3_MINIMIZED),
    underground: !!(s3 & C.STATUS3_UNDERGROUND),
    underwater: !!(s3 & C.STATUS3_UNDERWATER),
    onAir: !!(s3 & C.STATUS3_ON_AIR),
    rooted: !!(s3 & C.STATUS3_ROOTED),
    smackedDown: !!(s3 & C.STATUS3_SMACKED_DOWN),
    magnetRise: !!(s3 & C.STATUS3_MAGNET_RISE),
    telekinesis: !!(s3 & C.STATUS3_TELEKINESIS),
    embargo: !!(s3 & C.STATUS3_EMBARGO),
    gastroAcid: !!(s3 & C.STATUS3_GASTRO_ACID),
    foresight: !!(s2 & C.STATUS2_FORESIGHT),
    miracleEye: !!(s3 & C.STATUS3_MIRACLE_EYED),
    tarShot: ds.tarShot,
    transformed: !!(s2 & C.STATUS2_TRANSFORMED),
    unburden: !!(rf & C.RESOURCE_FLAG_UNBURDEN),
    slowStartActive: ds.slowStartTimer !== 0,
    autotomizeCount: ds.autotomizeCount,
    stockpile: ds.stockpileCounter,
    justSwitchedIn: ds.isFirstTurn === 2,
    focusEnergy: !!(s2 & C.STATUS2_FOCUS_ENERGY),
    laserFocus: !!(s3 & C.STATUS3_LASER_FOCUS),
  };
}

/** gSideStatuses[side] as the engine's Side. */
export function engineSide(side: number): Side {
  const s = G.sideStatuses[side];
  return {
    reflect: !!(s & C.SIDE_STATUS_REFLECT),
    lightScreen: !!(s & C.SIDE_STATUS_LIGHTSCREEN),
    auroraVeil: !!(s & C.SIDE_STATUS_AURORA_VEIL),
    tailwind: !!(s & C.SIDE_STATUS_TAILWIND),
    luckyChant: !!(s & C.SIDE_STATUS_LUCKY_CHANT),
  };
}

/** gBattleWeather / gFieldStatuses as the engine's Field. Weather source: *_PERMANENT = ability (Drizzle...),
 * *_PRIMAL = primal, otherwise a move.
 * TODO(port): WEATHER_RAIN_DOWNPOUR alone (no TEMPORARY bit) boosts nothing in the game's damage formula, but maps
 * to "rain from a move" here (the engine has no such source). */
export function engineField(): Field {
  const w = G.battleWeather, f = G.fieldStatuses;
  let weather: WeatherKind = "none";
  let weatherSource: WeatherSource = "move";
  const src = (permanent: number, primal: number): WeatherSource => (w & primal ? "primal" : w & permanent ? "ability" : "move");
  if (w & C.WEATHER_RAIN_ANY) [weather, weatherSource] = ["rain", src(C.WEATHER_RAIN_PERMANENT, C.WEATHER_RAIN_PRIMAL)];
  else if (w & C.WEATHER_SUN_ANY) [weather, weatherSource] = ["sun", src(C.WEATHER_SUN_PERMANENT, C.WEATHER_SUN_PRIMAL)];
  else if (w & C.WEATHER_SANDSTORM_ANY) [weather, weatherSource] = ["sand", src(C.WEATHER_SANDSTORM_PERMANENT, 0)];
  else if (w & C.WEATHER_HAIL_ANY) [weather, weatherSource] = ["hail", src(C.WEATHER_HAIL_PERMANENT, 0)];
  else if (w & C.WEATHER_STRONG_WINDS) [weather, weatherSource] = ["strongWinds", "primal"];
  return {
    weather,
    weatherSource,
    terrain: f & C.STATUS_FIELD_ELECTRIC_TERRAIN ? "electric" : f & C.STATUS_FIELD_GRASSY_TERRAIN ? "grassy"
      : f & C.STATUS_FIELD_MISTY_TERRAIN ? "misty" : f & C.STATUS_FIELD_PSYCHIC_TERRAIN ? "psychic" : "none",
    gravity: !!(f & C.STATUS_FIELD_GRAVITY),
    magicRoom: !!(f & C.STATUS_FIELD_MAGIC_ROOM),
    wonderRoom: !!(f & C.STATUS_FIELD_WONDER_ROOM),
    ionDeluge: !!(f & C.STATUS_FIELD_ION_DELUGE),
    doubles: IsDoubleBattle(),
    inverse: !!G.inverseBattle,
  };
}

/** The engine's Battle for attacker atk against defender def, from G. Allies are given in doubles when alive. */
export function engineBattle(atk: number, def: number): Battle {
  const battle: Battle = {
    field: engineField(),
    attacker: engineBattler(atk),
    defender: engineBattler(def),
    attackerSide: engineSide(GetBattlerSide(atk)),
    defenderSide: engineSide(GetBattlerSide(def)),
  };
  if (IsDoubleBattle()) {
    if (IsBattlerAlive(BATTLE_PARTNER(atk))) battle.attackerAlly = engineBattler(BATTLE_PARTNER(atk));
    if (IsBattlerAlive(BATTLE_PARTNER(def))) battle.defenderAlly = engineBattler(BATTLE_PARTNER(def));
  }
  return battle;
}

/** The turn-dependent inputs CalcMoveBasePower reads from the game's globals, as far as the state has them.
 * Not modelled (engine defaults): Magnitude / Present power, Triple Kick power, Echoed Voice and Metronome
 * streaks, Lash Out, Retaliate, Stomping Tantrum, Pursuit vs a switch. */
export function engineMoveContext(atk: number, def: number): MoveContext {
  const ps = G.protectStructs;
  const order = (b: number) => GetBattlerTurnOrderNum(b);
  return {
    // Payback (and Analytic: in singles "after the target" and "last" are the same).
    movesLast: order(atk) > order(def),
    movesFirst: order(atk) < order(def),
    hitByTargetThisTurn: (ps[atk].physicalDmg !== 0 && ps[atk].physicalBattlerId === def) ||
      (ps[atk].specialDmg !== 0 && ps[atk].specialBattlerId === def),
    targetHurtThisTurn: ps[def].physicalDmg !== 0 || ps[def].specialDmg !== 0,
    furyCutterCount: G.disableStructs[atk].furyCutterCounter,
    // Quirk: the power doubles for each of (5 - rolloutTimer - 1) hits, so with no Rollout in progress
    // (timer 0) the AI sees Rollout / Ice Ball at 16x power.
    rolloutHit: 5 - G.disableStructs[atk].rolloutTimer,
    helpingHand: ps[atk].helpingHand,
  };
}

const MOLD_BREAKERS = new Set(["ABILITY_MOLD_BREAKER", "ABILITY_TERAVOLT", "ABILITY_TURBOBLAZE"]);

/** CalculateMoveDamage, through the engine (formula only: no absorb/immunity abilities, no fixed damage).
 * randomFactor FALSE: the top roll. Returns 0 when the type effectiveness is 0.
 * moveType must be what SetTypeBeforeUsingMove set (as the AI passes it); the engine works the type out itself.
 * updateFlags only refreshes gMoveResultFlags (the ability-record side effects are not modelled). */
export function CalculateMoveDamage(move: string, battlerAtk: number, battlerDef: number, moveType: string,
  fixedBasePower: number, isCrit: boolean, randomFactor: boolean, updateFlags: boolean): number {
  const typeEffectiveness = CalcTypeEffectivenessMultiplier(move, moveType, battlerAtk, battlerDef, updateFlags);
  if (typeEffectiveness === 0) return 0;

  const rolls = damageRolls(move, battlerAtk, battlerDef, fixedBasePower, isCrit);
  if (!rolls.length) return 0;
  // rolls[i] is the damage for Random() % 16 == 15 - i.
  if (randomFactor) return rolls[15 - G.rng.mod(16)];
  return rolls[rolls.length - 1];
}

/** The AI asks for the same damage many times per decision: results are cached per state, keyed on everything
 * in G the engine reads (the battlers, field, sides, and the turn data the move context uses). */
const damageCache = new WeakMap<object, Map<string, number[]>>();

function stateKey(): string {
  return JSON.stringify([
    G.battleMons, G.statuses3, G.statuses4, G.resourceFlags, G.disableStructs, G.protectStructs, G.sideStatuses,
    G.fieldStatuses, G.battleWeather, G.lastMoves, G.lastLandedMoves, G.lastHitBy, G.battleStruct.dynamicMoveType,
    G.battlerAttacker, G.battlerTarget, G.currentMove, G.battleTurnCounter, G.inverseBattle,
  ]);
}

function damageRolls(move: string, battlerAtk: number, battlerDef: number, fixedBasePower: number, isCrit: boolean): number[] {
  let cache = damageCache.get(G);
  if (!cache) damageCache.set(G, (cache = new Map()));
  const key = `${move}|${battlerAtk}|${battlerDef}|${fixedBasePower}|${isCrit}|${stateKey()}`;
  let rolls = cache.get(key);
  if (!rolls) cache.set(key, (rolls = computeDamageRolls(move, battlerAtk, battlerDef, fixedBasePower, isCrit)));
  return rolls;
}

function computeDamageRolls(move: string, battlerAtk: number, battlerDef: number, fixedBasePower: number, isCrit: boolean): number[] {
  const battle = engineBattle(battlerAtk, battlerDef);
  // Mold Breaker never applies during move selection (see GetBattlerAbility); these abilities do nothing else
  // in the formula, so hiding them keeps the engine from ignoring the target's ability.
  // TODO(port): moves with FLAG_TARGET_ABILITY_IGNORED (Sunsteel Strike, Moongeist Beam...) still ignore it in
  // the engine; the engine needs a context flag to turn that off.
  if (MOLD_BREAKERS.has(battle.attacker.ability)) battle.attacker = { ...battle.attacker, ability: "ABILITY_NONE" };
  const r = calculateDamage(battle, move, {
    ...engineMoveContext(battlerAtk, battlerDef),
    formulaOnly: true,
    isCrit,
    ...(fixedBasePower ? { fixedBasePower } : {}),
  });
  return r.rolls;
}
