// battle_ai_util.c, second half: from GetMovesArray to the end of the file.
// Knowledge rules, status checks, partner and party logic, ability ratings and the Increase*Score helpers.

import { items } from "../data/inclement.ts";
import { gBattleMoves, moveHasFlag } from "./data.ts";
import {
  BATTLE_PARTNER, BATTLE_OPPOSITE, B_SIDE_PLAYER, C, G, GetBattlerSide, IsBattlerAlive, IsDoubleBattle,
  MAX_BATTLERS_COUNT, MAX_MON_MOVES, PARTY_SIZE, STAT_ACC, STAT_ATK, STAT_DEF, STAT_EVASION, STAT_SPATK, STAT_SPDEF,
  STAT_SPEED, DEFAULT_STAT_STAGE, gBitTable, idiv, toU8, toU16, partyOf,
  type BattleMon, type PartyMon,
} from "./state.ts";
import {
  CanBattlerGetOrLoseItem, CheckMoveLimitations, DoesSubstituteBlockMove, GetBattleMoveSplit, GetBattlerHoldEffect,
  GetBattlerTotalSpeedStat, GetMonAbility, GetWhoStrikesFirst, IS_BATTLER_OF_TYPE, IS_MOVE_PHYSICAL, IS_MOVE_SPECIAL,
  IS_MOVE_STATUS, IsAbilityStatusProtected, IsBattlerGrounded, PokemonToBattleMon,
} from "./bridge.ts";
import {
  AI_CalcDamage, AI_GetAbility, AI_GetHoldEffect, AI_GetMoveAccuracy, AI_GetMoveEffectiveness, AI_IsAbilityOnSide,
  AI_IsTerrainAffected, AI_RandLessThan, AI_WeatherHasEffect, AtMaxHp, CanAIFaintTarget, CanTargetFaintAi,
  CanTargetFaintAiWithMod, GetHealthPercentage, IsAiFaster, IsBattlerAIControlled,
} from "./util_a.ts";
import { GetAIPartyIndexes, ShouldSwitch } from "./switch.ts";

/** The game's 0xFFFF "no move / item use" marker, as a move string. */
const MOVE_UNAVAILABLE = "MOVE_UNAVAILABLE";
// NUM_BATTLE_STATS is NUM_STATS + 2 = 8 (the generated constants.json reads it as 2, so it is not used here).
const NUM_BATTLE_STATS = STAT_EVASION + 1;
const AI_MOVE_HISTORY_COUNT = 3;
const STATUS1_TOXIC_TURN = (n: number) => n << 8;

const Cn = C as unknown as Record<string, number>;
/** gBattleMoves[move].target as the game's bit mask (the data stores e.g. "MOVE_TARGET_USER | MOVE_TARGET_ALLY"). */
const moveTargetMask = (move: string) =>
  gBattleMoves(move).target.split("|").reduce((m, s) => m | (Cn[s.trim()] ?? 0), 0);
/** gBattleMoves[move].argument as a number (missing = 0). */
const moveArgument = (move: string) => Number(gBattleMoves(move).argument ?? 0) || 0;
const isKnownMove = (m: string) => m !== "MOVE_NONE" && m !== MOVE_UNAVAILABLE;

// An empty party slot (reads past the end of a party).
const EMPTY_MON: PartyMon = {
  species: "SPECIES_NONE", level: 0, hp: 0, maxHP: 0, stats: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
  moves: ["MOVE_NONE", "MOVE_NONE", "MOVE_NONE", "MOVE_NONE"], pp: [0, 0, 0, 0], abilityNum: 0,
  ability: "ABILITY_NONE", heldItem: "ITEM_NONE", status: 0, nature: "", ivs: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
  evs: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 }, gender: "N", friendship: 0, isEgg: false,
};
const monAt = (party: PartyMon[], i: number): PartyMon => (i >= 0 && i < party.length ? party[i] : EMPTY_MON);
/** MON_DATA_SPECIES2 is SPECIES_EGG for eggs. */
const isEggMon = (mon: PartyMon) => mon.isEgg || mon.species === "SPECIES_EGG";

// ---------- Moveset knowledge ----------

/**
 * The moves the AI knows for a battler: its own side's real moves, or (for the player's battlers) only the moves
 * it has seen used, unless the trainer has AI_FLAG_CHECK_FOE. Returns the live array (like the C pointer).
 */
export function GetMovesArray(battler: number): string[] {
  if (IsBattlerAIControlled(battler) || IsBattlerAIControlled(BATTLE_PARTNER(battler))
    || (G.ai.aiFlags & C.AI_FLAG_CHECK_FOE))
    return G.battleMons[battler].moves;
  return G.history.usedMoves[battler];
}

export function HasOnlyMovesWithSplit(battlerId: number, split: string, onlyOffensive: boolean): boolean {
  const moves = GetMovesArray(battlerId);
  for (let i = 0; i < MAX_MON_MOVES; i++) {
    if (onlyOffensive && IS_MOVE_STATUS(moves[i])) continue;
    if (isKnownMove(moves[i]) && GetBattleMoveSplit(moves[i]) !== split) return false;
  }
  return true;
}

export function HasMoveWithSplit(battler: number, split: string): boolean {
  const moves = GetMovesArray(battler);
  for (let i = 0; i < MAX_MON_MOVES; i++) {
    if (isKnownMove(moves[i]) && GetBattleMoveSplit(moves[i]) === split) return true;
  }
  return false;
}

export function HasMoveWithType(battler: number, type: string): boolean {
  const moves = GetMovesArray(battler);
  for (let i = 0; i < MAX_MON_MOVES; i++) {
    if (isKnownMove(moves[i]) && gBattleMoves(moves[i]).type === type) return true;
  }
  return false;
}

export function HasMoveEffect(battlerId: number, moveEffect: string): boolean {
  const moves = GetMovesArray(battlerId);
  for (let i = 0; i < MAX_MON_MOVES; i++) {
    if (isKnownMove(moves[i]) && gBattleMoves(moves[i]).effect === moveEffect) return true;
  }
  return false;
}

export function HasMove(battlerId: number, move: string): boolean {
  const moves = GetMovesArray(battlerId);
  for (let i = 0; i < MAX_MON_MOVES; i++) {
    if (isKnownMove(moves[i]) && moves[i] === move) return true;
  }
  return false;
}

export function HasMoveWithLowAccuracy(
  battlerAtk: number, battlerDef: number, accCheck: number, ignoreStatus: boolean, atkAbility: string,
  defAbility: string, atkHoldEffect: string, defHoldEffect: string,
): boolean {
  const moves = GetMovesArray(battlerAtk);
  // Quirk: the usable-move mask is built from the battler's real moves even when `moves` is the seen-moves list.
  const moveLimitations = CheckMoveLimitations(battlerAtk, 0, 0xff);
  for (let i = 0; i < MAX_MON_MOVES; i++) {
    if (!isKnownMove(moves[i])) continue;
    if (!(gBitTable(i) & moveLimitations)) {
      if (ignoreStatus && IS_MOVE_STATUS(moves[i])) continue;
      else if ((!IS_MOVE_STATUS(moves[i]) && gBattleMoves(moves[i]).accuracy === 0)
        || (moveTargetMask(moves[i]) & (C.MOVE_TARGET_USER | C.MOVE_TARGET_OPPONENTS_FIELD)))
        continue;
      if (AI_GetMoveAccuracy(battlerAtk, battlerDef, atkAbility, defAbility, atkHoldEffect, defHoldEffect, moves[i])
        <= toU8(accCheck))
        return true;
    }
  }
  return false;
}

export function HasSleepMoveWithLowAccuracy(battlerAtk: number, battlerDef: number): boolean {
  const moveLimitations = CheckMoveLimitations(battlerAtk, 0, 0xff);
  const moves = GetMovesArray(battlerAtk);
  const d = G.ai.data;
  for (let i = 0; i < MAX_MON_MOVES; i++) {
    if (moves[i] === "MOVE_NONE") break;
    if (!(gBitTable(i) & moveLimitations)) {
      if (gBattleMoves(moves[i]).effect === "EFFECT_SLEEP"
        && AI_GetMoveAccuracy(battlerAtk, battlerDef, d.atkAbility, d.defAbility, d.atkHoldEffect, d.defHoldEffect,
          moves[i]) < 85)
        return true;
    }
  }
  return false;
}

const HEALING_EFFECTS = new Set([
  "EFFECT_RESTORE_HP", "EFFECT_MORNING_SUN", "EFFECT_SYNTHESIS", "EFFECT_MOONLIGHT", "EFFECT_SOFTBOILED",
  "EFFECT_ROOST", "EFFECT_SWALLOW", "EFFECT_WISH", "EFFECT_HEALING_WISH", "EFFECT_HEAL_PULSE", "EFFECT_REST",
]);
export function IsHealingMoveEffect(effect: string): boolean {
  return HEALING_EFFECTS.has(effect);
}

export function HasHealingEffect(battlerId: number): boolean {
  const moves = GetMovesArray(battlerId);
  for (let i = 0; i < MAX_MON_MOVES; i++) {
    if (isKnownMove(moves[i]) && IsHealingMoveEffect(gBattleMoves(moves[i]).effect)) return true;
  }
  return false;
}

// No Retreat is left out of the list in the game.
const TRAPPING_EFFECTS = new Set(["EFFECT_MEAN_LOOK", "EFFECT_TRAP", "EFFECT_HIT_PREVENT_ESCAPE", "EFFECT_FAIRY_LOCK"]);
export function IsTrappingMoveEffect(effect: string): boolean {
  return TRAPPING_EFFECTS.has(effect);
}

export function HasTrappingMoveEffect(battler: number): boolean {
  const moves = GetMovesArray(battler);
  for (let i = 0; i < MAX_MON_MOVES; i++) {
    if (isKnownMove(moves[i]) && IsTrappingMoveEffect(gBattleMoves(moves[i]).effect)) return true;
  }
  return false;
}

export function HasThawingMove(battlerId: number): boolean {
  const moves = GetMovesArray(battlerId);
  for (let i = 0; i < MAX_MON_MOVES; i++) {
    if (isKnownMove(moves[i]) && moveHasFlag(moves[i], "FLAG_THAW_USER")) return true;
  }
  return false;
}

export function IsUngroundingEffect(effect: string): boolean {
  return effect === "EFFECT_MAGNET_RISE";
}

const ATTACK_BOOST_EFFECTS = new Set([
  "EFFECT_ATTACK_UP", "EFFECT_ATTACK_UP_2", "EFFECT_ATTACK_ACCURACY_UP", "EFFECT_ATTACK_SPATK_UP",
  "EFFECT_DRAGON_DANCE", "EFFECT_COIL", "EFFECT_BELLY_DRUM", "EFFECT_BULK_UP", "EFFECT_GROWTH",
]);
/** Used for Anger Point. */
export function IsAttackBoostMoveEffect(effect: string): boolean {
  return ATTACK_BOOST_EFFECTS.has(effect);
}

const STAT_RAISING_EFFECTS = new Set([
  "EFFECT_ATTACK_UP", "EFFECT_ATTACK_UP_2", "EFFECT_DEFENSE_UP", "EFFECT_DEFENSE_UP_2", "EFFECT_DEFENSE_UP_3",
  "EFFECT_SPEED_UP", "EFFECT_SPEED_UP_2", "EFFECT_SPECIAL_ATTACK_UP", "EFFECT_SPECIAL_ATTACK_UP_2",
  "EFFECT_SPECIAL_ATTACK_UP_3", "EFFECT_SPECIAL_DEFENSE_UP", "EFFECT_SPECIAL_DEFENSE_UP_2", "EFFECT_ACCURACY_UP",
  "EFFECT_ACCURACY_UP_2", "EFFECT_EVASION_UP", "EFFECT_EVASION_UP_2", "EFFECT_MINIMIZE", "EFFECT_DEFENSE_CURL",
  "EFFECT_CHARGE", "EFFECT_CALM_MIND", "EFFECT_COSMIC_POWER", "EFFECT_DRAGON_DANCE", "EFFECT_ACUPRESSURE",
  "EFFECT_SHELL_SMASH", "EFFECT_SHIFT_GEAR", "EFFECT_ATTACK_ACCURACY_UP", "EFFECT_ATTACK_SPATK_UP", "EFFECT_GROWTH",
  "EFFECT_COIL", "EFFECT_QUIVER_DANCE", "EFFECT_BULK_UP", "EFFECT_GEOMANCY", "EFFECT_STOCKPILE",
]);
export function IsStatRaisingEffect(effect: string): boolean {
  return STAT_RAISING_EFFECTS.has(effect);
}

// Only plain stat drops (not Defog, Gravity...).
const STAT_LOWERING_EFFECTS = new Set([
  "EFFECT_ATTACK_DOWN", "EFFECT_DEFENSE_DOWN", "EFFECT_SPEED_DOWN", "EFFECT_SPECIAL_ATTACK_DOWN",
  "EFFECT_SPECIAL_DEFENSE_DOWN", "EFFECT_ACCURACY_DOWN", "EFFECT_EVASION_DOWN", "EFFECT_ATTACK_DOWN_2",
  "EFFECT_DEFENSE_DOWN_2", "EFFECT_SPEED_DOWN_2", "EFFECT_SPECIAL_ATTACK_DOWN_2", "EFFECT_SPECIAL_DEFENSE_DOWN_2",
  "EFFECT_ACCURACY_DOWN_2", "EFFECT_EVASION_DOWN_2", "EFFECT_TICKLE", "EFFECT_CAPTIVATE", "EFFECT_NOBLE_ROAR",
]);
export function IsStatLoweringEffect(effect: string): boolean {
  return STAT_LOWERING_EFFECTS.has(effect);
}

export function HasDamagingMove(battlerId: number): boolean {
  const moves = GetMovesArray(battlerId);
  for (let i = 0; i < MAX_MON_MOVES; i++) {
    if (isKnownMove(moves[i]) && gBattleMoves(moves[i]).power !== 0) return true;
  }
  return false;
}

export function HasDamagingMoveOfType(battlerId: number, type: string): boolean {
  const moves = GetMovesArray(battlerId);
  for (let i = 0; i < MAX_MON_MOVES; i++) {
    if (isKnownMove(moves[i]) && gBattleMoves(moves[i]).type === type && gBattleMoves(moves[i]).power !== 0)
      return true;
  }
  return false;
}

const INSTRUCT_BANNED_MOVES = new Set([
  "MOVE_INSTRUCT", "MOVE_BIDE", "MOVE_FOCUS_PUNCH", "MOVE_BEAK_BLAST", "MOVE_SHELL_TRAP", "MOVE_SKETCH",
  "MOVE_TRANSFORM", "MOVE_MIMIC", "MOVE_KINGS_SHIELD", "MOVE_STRUGGLE", "MOVE_BOUNCE", "MOVE_DIG", "MOVE_DIVE",
  "MOVE_FLY", "MOVE_FREEZE_SHOCK", "MOVE_GEOMANCY", "MOVE_ICE_BURN", "MOVE_PHANTOM_FORCE", "MOVE_RAZOR_WIND",
  "MOVE_SHADOW_FORCE", "MOVE_SKULL_BASH", "MOVE_SKY_ATTACK", "MOVE_SKY_DROP", "MOVE_SOLAR_BEAM", "MOVE_SOLAR_BLADE",
]);
export function IsInstructBannedMove(move: string): boolean {
  return INSTRUCT_BANNED_MOVES.has(move);
}

const ENCORE_ENCOURAGED_EFFECTS = new Set([
  "EFFECT_DREAM_EATER", "EFFECT_ATTACK_UP", "EFFECT_DEFENSE_UP", "EFFECT_SPEED_UP", "EFFECT_SPECIAL_ATTACK_UP",
  "EFFECT_HAZE", "EFFECT_ROAR", "EFFECT_CONVERSION", "EFFECT_TOXIC", "EFFECT_LIGHT_SCREEN", "EFFECT_REST",
  "EFFECT_SUPER_FANG", "EFFECT_SPECIAL_DEFENSE_UP_2", "EFFECT_CONFUSE", "EFFECT_POISON", "EFFECT_PARALYZE",
  "EFFECT_LEECH_SEED", "EFFECT_DO_NOTHING", "EFFECT_ATTACK_UP_2", "EFFECT_ENCORE", "EFFECT_CONVERSION_2",
  "EFFECT_LOCK_ON", "EFFECT_HEAL_BELL", "EFFECT_MEAN_LOOK", "EFFECT_NIGHTMARE", "EFFECT_PROTECT",
  "EFFECT_SKILL_SWAP", "EFFECT_FORESIGHT", "EFFECT_PERISH_SONG", "EFFECT_SANDSTORM", "EFFECT_ENDURE",
  "EFFECT_SWAGGER", "EFFECT_ATTRACT", "EFFECT_SAFEGUARD", "EFFECT_RAIN_DANCE", "EFFECT_SUNNY_DAY",
  "EFFECT_BELLY_DRUM", "EFFECT_PSYCH_UP", "EFFECT_FUTURE_SIGHT", "EFFECT_FAKE_OUT", "EFFECT_STOCKPILE",
  "EFFECT_SPIT_UP", "EFFECT_SWALLOW", "EFFECT_HAIL", "EFFECT_TORMENT", "EFFECT_WILL_O_WISP", "EFFECT_FOLLOW_ME",
  "EFFECT_CHARGE", "EFFECT_TRICK", "EFFECT_ROLE_PLAY", "EFFECT_INGRAIN", "EFFECT_RECYCLE", "EFFECT_KNOCK_OFF",
  "EFFECT_IMPRISON", "EFFECT_REFRESH", "EFFECT_GRUDGE", "EFFECT_TEETER_DANCE", "EFFECT_MUD_SPORT",
  "EFFECT_WATER_SPORT", "EFFECT_DRAGON_DANCE", "EFFECT_CAMOUFLAGE",
]);
export function IsEncoreEncouragedEffect(moveEffect: string): boolean {
  return ENCORE_ENCOURAGED_EFFECTS.has(moveEffect);
}

const RECHARGE_MOVES = new Set([
  "MOVE_HYPER_BEAM", "MOVE_BLAST_BURN", "MOVE_HYDRO_CANNON", "MOVE_FRENZY_PLANT", "MOVE_GIGA_IMPACT",
  "MOVE_ROCK_WRECKER", "MOVE_ROAR_OF_TIME", "MOVE_PRISMATIC_LASER", "MOVE_METEOR_ASSAULT", "MOVE_ETERNABEAM",
]);
export function MoveRequiresRecharging(move: string): boolean {
  return RECHARGE_MOVES.has(move);
}

const OTHER_MOVE_CALLING_MOVES = new Set([
  "MOVE_ASSIST", "MOVE_COPYCAT", "MOVE_ME_FIRST", "MOVE_METRONOME", "MOVE_MIRROR_MOVE", "MOVE_NATURE_POWER",
  "MOVE_SLEEP_TALK",
]);
export function MoveCallsOtherMove(move: string): boolean {
  return OTHER_MOVE_CALLING_MOVES.has(move);
}

/** `flags` is one move flag name ("FLAG_SOUND"...), as every caller passes a single flag. */
export function TestMoveFlagsInMoveset(battler: number, flags: string): boolean {
  const moves = GetMovesArray(battler);
  for (let i = 0; i < MAX_MON_MOVES; i++) {
    if (isKnownMove(moves[i]) && moveHasFlag(moves[i], flags)) return true;
  }
  return false;
}

// ---------- End-of-turn damage ----------

function GetLeechSeedDamage(battlerId: number): number {
  let damage = 0;
  if ((G.statuses3[battlerId] & C.STATUS3_LEECHSEED)
    && G.battleMons[G.statuses3[battlerId] & C.STATUS3_LEECHSEED_BATTLER].hp !== 0) {
    damage = Math.floor(G.battleMons[battlerId].maxHP / 8);
    if (damage === 0) damage = 1;
  }
  return damage;
}

function GetNightmareDamage(battlerId: number): number {
  let damage = 0;
  const mon = G.battleMons[battlerId];
  if ((mon.status2 & C.STATUS2_NIGHTMARE) && (mon.status1 & C.STATUS1_SLEEP)) {
    damage = Math.floor(mon.maxHP / 4);
    if (damage === 0) damage = 1;
  }
  return damage;
}

function GetCurseDamage(battlerId: number): number {
  let damage = 0;
  if (G.battleMons[battlerId].status2 & C.STATUS2_CURSED) {
    damage = Math.floor(G.battleMons[battlerId].maxHP / 4);
    if (damage === 0) damage = 1;
  }
  return damage;
}

/** The AI doesn't know how many wrap turns are left. */
function GetTrapDamage(battlerId: number): number {
  let damage = 0;
  const holdEffect = AI_GetHoldEffect(G.battleStruct.wrappedBy[battlerId]);
  const mon = G.battleMons[battlerId];
  if (mon.status2 & C.STATUS2_WRAPPED) {
    // Quirk: the ternary binds looser than the division: maxHP / (B_BINDING_DAMAGE >= GEN_6) is just maxHP
    // (the config is Gen 7), so the "damage" is the constant 6 (Binding Band) or 8, not a fraction of max HP.
    if (holdEffect === "HOLD_EFFECT_BINDING_BAND") damage = mon.maxHP ? 6 : 8;
    else damage = mon.maxHP ? 8 : 16;
    if (damage === 0) damage = 1;
  }
  return damage;
}

function GetPoisonDamage(battlerId: number): number {
  let damage = 0;
  if (AI_GetAbility(battlerId) === "ABILITY_POISON_HEAL") return damage;
  const mon = G.battleMons[battlerId];
  if (mon.status1 & C.STATUS1_POISON) {
    damage = Math.floor(mon.maxHP / 8);
    if (damage === 0) damage = 1;
  } else if (mon.status1 & C.STATUS1_TOXIC_POISON) {
    damage = Math.floor(mon.maxHP / 16);
    if (damage === 0) damage = 1;
    // Quirk: this advances the battler's real toxic counter every time the AI asks (a lasting side effect on
    // the battle state), then uses the advanced counter.
    if ((mon.status1 & C.STATUS1_TOXIC_COUNTER) !== STATUS1_TOXIC_TURN(15))
      mon.status1 += STATUS1_TOXIC_TURN(1);
    damage *= (mon.status1 & C.STATUS1_TOXIC_COUNTER) >> 8;
  }
  return damage;
}

function BattlerAffectedBySandstorm(battlerId: number, ability: string): boolean {
  return !IS_BATTLER_OF_TYPE(battlerId, "Rock")
    && !IS_BATTLER_OF_TYPE(battlerId, "Ground")
    && !IS_BATTLER_OF_TYPE(battlerId, "Steel")
    && ability !== "ABILITY_SAND_VEIL"
    && ability !== "ABILITY_SAND_FORCE"
    && ability !== "ABILITY_SAND_RUSH"
    && ability !== "ABILITY_OVERCOAT";
}

function BattlerAffectedByHail(battlerId: number, ability: string): boolean {
  return !IS_BATTLER_OF_TYPE(battlerId, "Ice")
    && ability !== "ABILITY_SNOW_CLOAK"
    && ability !== "ABILITY_OVERCOAT"
    && ability !== "ABILITY_ICE_BODY";
}

function GetWeatherDamage(battlerId: number): number {
  const ability = AI_GetAbility(battlerId);
  const holdEffect = AI_GetHoldEffect(battlerId);
  let damage = 0;
  if (!AI_WeatherHasEffect()) return 0;
  const hidden = G.statuses3[battlerId] & (C.STATUS3_UNDERGROUND | C.STATUS3_UNDERWATER);
  if (G.battleWeather & C.WEATHER_SANDSTORM_ANY) {
    if (BattlerAffectedBySandstorm(battlerId, ability) && !hidden && holdEffect !== "HOLD_EFFECT_SAFETY_GOGGLES") {
      damage = Math.floor(G.battleMons[battlerId].maxHP / 16);
      if (damage === 0) damage = 1;
    }
  }
  if ((G.battleWeather & C.WEATHER_HAIL_ANY) && ability !== "ABILITY_ICE_BODY") {
    if (BattlerAffectedByHail(battlerId, ability) && !hidden && holdEffect !== "HOLD_EFFECT_SAFETY_GOGGLES") {
      damage = Math.floor(G.battleMons[battlerId].maxHP / 16);
      if (damage === 0) damage = 1;
    }
  }
  return damage;
}

/** Leech Seed + Nightmare + Curse + binding + poison + weather damage expected at the end of the turn. */
export function GetBattlerSecondaryDamage(battlerId: number): number {
  if (AI_GetAbility(battlerId) === "ABILITY_MAGIC_GUARD") return 0;
  return GetLeechSeedDamage(battlerId)
    + GetNightmareDamage(battlerId)
    + GetCurseDamage(battlerId)
    + GetTrapDamage(battlerId)
    + GetPoisonDamage(battlerId)
    + GetWeatherDamage(battlerId);
}

export function BattlerWillFaintFromWeather(battler: number, ability: string): boolean {
  // Quirk: never checks that sandstorm or hail is actually up; any battler not immune to one of them counts.
  return (BattlerAffectedBySandstorm(battler, ability) || BattlerAffectedByHail(battler, ability))
    && G.battleMons[battler].hp <= Math.floor(G.battleMons[battler].maxHP / 16);
}

/** Quirk: `ability` is ignored (GetBattlerSecondaryDamage looks the ability up itself). */
export function BattlerWillFaintFromSecondaryDamage(battler: number, _ability: string): boolean {
  return GetBattlerSecondaryDamage(battler) !== 0
    && G.battleMons[battler].hp <= Math.floor(G.battleMons[battler].maxHP / 16);
}

function AnyUsefulStatIsRaised(battler: number): boolean {
  for (let statId = STAT_ATK; statId < NUM_BATTLE_STATS; statId++) {
    if (G.battleMons[battler].statStages[statId] > DEFAULT_STAT_STAGE) {
      switch (statId) {
        case STAT_ATK:
          if (HasMoveWithSplit(battler, "SPLIT_PHYSICAL")) return true;
          break;
        case STAT_SPATK:
          if (HasMoveWithSplit(battler, "SPLIT_SPECIAL")) return true;
          break;
        case STAT_SPEED:
          return true;
      }
    }
  }
  return false;
}

/** The party mon in slot `switchBattler` of battlerId's side (an empty mon past the end of the party). */
export function GetPartyBattlerPartyData(battlerId: number, switchBattler: number): PartyMon {
  const party = GetBattlerSide(battlerId) === B_SIDE_PLAYER ? G.playerParty : G.enemyParty;
  return monAt(party, toU8(switchBattler));
}

function PartyBattlerShouldAvoidHazards(currBattler: number, switchBattler: number): boolean {
  const mon = GetPartyBattlerPartyData(currBattler, switchBattler);
  const ability = GetMonAbility(mon); // the AI knows its own party
  // Quirk: the held item's id is passed where a battler id is expected (cut to u8), so this reads the hold
  // effect of whatever battler that number points at (item id 0..3 → a real battler, e.g. no item → battler 0).
  const asBattler = (items[mon.heldItem]?.id ?? 0) & 0xff;
  // TODO(port): ids 4+ read memory past gBattleMons in the game; treated as no hold effect here.
  const holdEffect = asBattler < MAX_BATTLERS_COUNT ? GetBattlerHoldEffect(asBattler, true) : "HOLD_EFFECT_NONE";
  const flags = G.sideStatuses[GetBattlerSide(currBattler)]
    & (C.SIDE_STATUS_SPIKES | C.SIDE_STATUS_STEALTH_ROCK | C.SIDE_STATUS_STICKY_WEB | C.SIDE_STATUS_TOXIC_SPIKES);

  if (flags === 0) return false;
  if (ability === "ABILITY_MAGIC_GUARD" || ability === "ABILITY_LEVITATE"
    || holdEffect === "HOLD_EFFECT_HEAVY_DUTY_BOOTS")
    return false;
  if ((flags & (C.SIDE_STATUS_SPIKES | C.SIDE_STATUS_STEALTH_ROCK)) && mon.hp < Math.floor(mon.maxHP / 8))
    return true;
  return false;
}

const DONT_PIVOT = 0, CAN_TRY_PIVOT = 1, PIVOT = 2;
const breaksOnFullHp = (defAbility: string) =>
  G.ai.data.defHoldEffect === "HOLD_EFFECT_FOCUS_SASH" || defAbility === "ABILITY_STURDY"
  || defAbility === "ABILITY_MULTISCALE" || defAbility === "ABILITY_SHADOW_SHIELD";

/** Returns 0 (don't pivot), 1 (can try pivoting) or 2 (pivot), like the game's enum. */
export function ShouldPivot(battlerAtk: number, battlerDef: number, defAbility: string, move: string,
  _moveIndex: number): number {
  // A real boost to evasion counts for any attacker.
  const hasStatBoost = AnyUsefulStatIsRaised(battlerAtk) || G.battleMons[battlerDef].statStages[STAT_EVASION] >= 9;
  const backupBattler = G.activeBattler;
  G.activeBattler = battlerAtk;
  const shouldSwitch = ShouldSwitch();
  const battlerToSwitch = toU8(G.battleStruct.AI_monToSwitchIntoId[G.activeBattler]);
  G.activeBattler = backupBattler;

  if (PartyBattlerShouldAvoidHazards(battlerAtk, battlerToSwitch)) return DONT_PIVOT;

  if (!IsDoubleBattle()) {
    if (CountUsablePartyMons(battlerAtk) === 0) return CAN_TRY_PIVOT; // can't switch, the hit may still help

    if (GetWhoStrikesFirst(battlerAtk, battlerDef, true) === 0) {
      // AI moves first
      if (!CanAIFaintTarget(battlerAtk, battlerDef, 0)) {
        if (CanAIFaintTarget(battlerAtk, battlerDef, 2)) {
          if (CanTargetFaintAi(battlerDef, battlerAtk)) return PIVOT; // won't live for the second hit
          if (!IS_MOVE_STATUS(move) && (shouldSwitch || (AtMaxHp(battlerDef) && breaksOnFullHp(defAbility))))
            return PIVOT;
        } else if (!hasStatBoost) {
          if (!IS_MOVE_STATUS(move) && AtMaxHp(battlerDef) && breaksOnFullHp(defAbility)) return PIVOT;
          if (shouldSwitch) return PIVOT;
        }
      }
    } else {
      // foe moves first
      if (CanTargetFaintAi(battlerDef, battlerAtk)) {
        if (gBattleMoves(move).effect === "EFFECT_TELEPORT") return DONT_PIVOT;
        return CAN_TRY_PIVOT;
      } else if (CanTargetFaintAiWithMod(battlerDef, battlerAtk, 0, 2)) {
        // foe 2HKOs the AI
        if (CanAIFaintTarget(battlerAtk, battlerDef, 0)) {
          if (!BattlerWillFaintFromSecondaryDamage(battlerAtk, G.ai.data.atkAbility)) return CAN_TRY_PIVOT;
        } else {
          return PIVOT;
        }
      } else {
        // foe needs 3+ hits
        if (CanAIFaintTarget(battlerAtk, battlerDef, 0)) {
          if (!BattlerWillFaintFromSecondaryDamage(battlerAtk, G.ai.data.atkAbility) && !hasStatBoost)
            return CAN_TRY_PIVOT;
        } else if (CanAIFaintTarget(battlerAtk, battlerDef, 2)) {
          // Quirk: tests for a *status* move (the intent was a damaging one) and then answers DONT_PIVOT.
          if (IS_MOVE_STATUS(move) && (shouldSwitch
            || (G.ai.data.defHoldEffect === "HOLD_EFFECT_FOCUS_SASH" && AtMaxHp(battlerDef))))
            return DONT_PIVOT;
          return CAN_TRY_PIVOT;
        } else if (!hasStatBoost) {
          return CAN_TRY_PIVOT;
        }
      }
    }
  }
  return DONT_PIVOT;
}

export function CanKnockOffItem(battler: number, item: string): boolean {
  if (item === "ITEM_NONE") return false;
  // B_TRAINERS_KNOCK_OFF_ITEMS is defined, so trainer battles are in the list.
  if (!(G.battleTypeFlags & (C.BATTLE_TYPE_EREADER_TRAINER | C.BATTLE_TYPE_FRONTIER | C.BATTLE_TYPE_LINK
    | C.BATTLE_TYPE_RECORDED_LINK | C.BATTLE_TYPE_SECRET_BASE | C.BATTLE_TYPE_TRAINER))
    && GetBattlerSide(battler) === B_SIDE_PLAYER)
    return false;
  if (AI_GetAbility(battler) === "ABILITY_STICKY_HOLD") return false;
  if (!CanBattlerGetOrLoseItem(battler, item)) return false;
  return true;
}

// ---------- Status checks ----------

export function IsBattlerIncapacitated(battler: number, ability: string): boolean {
  const mon = G.battleMons[battler];
  // With a thawing move the AI assumes the battler will use it, so freeze doesn't count.
  if ((mon.status1 & C.STATUS1_FREEZE) && !HasThawingMove(battler)) return true;
  if (mon.status1 & C.STATUS1_SLEEP) return true;
  if ((mon.status2 & C.STATUS2_RECHARGE)
    || (ability === "ABILITY_TRUANT" && G.disableStructs[battler].truantCounter !== 0))
    return true;
  return false;
}

export function AI_CanSleep(battler: number, ability: string): boolean {
  if (ability === "ABILITY_INSOMNIA"
    || ability === "ABILITY_VITAL_SPIRIT"
    || (G.battleMons[battler].status1 & C.STATUS1_ANY)
    || (G.sideStatuses[GetBattlerSide(battler)] & C.SIDE_STATUS_SAFEGUARD)
    // Quirk: any battler counts as protected by terrain, grounded or not.
    || (G.fieldStatuses & (C.STATUS_FIELD_MISTY_TERRAIN | C.STATUS_FIELD_ELECTRIC_TERRAIN))
    || IsAbilityStatusProtected(battler))
    return false;
  return true;
}

export function AI_CanPutToSleep(battlerAtk: number, battlerDef: number, defAbility: string, move: string,
  partnerMove: string): boolean {
  if (!AI_CanSleep(battlerDef, defAbility)
    || DoesSubstituteBlockMove(battlerAtk, battlerDef, move)
    || PartnerMoveEffectIsStatusSameTarget(BATTLE_PARTNER(battlerAtk), battlerDef, partnerMove))
    return false;
  return true;
}

function AI_CanPoisonType(battlerAttacker: number, battlerTarget: number): boolean {
  // Quirk: reads gCurrentMove (the move being executed), not the move the AI is scoring.
  return (AI_GetAbility(battlerAttacker) === "ABILITY_CORROSION" && gBattleMoves(G.currentMove).split === "SPLIT_STATUS")
    || !(IS_BATTLER_OF_TYPE(battlerTarget, "Poison") || IS_BATTLER_OF_TYPE(battlerTarget, "Steel"));
}

function AI_CanBePoisoned(battlerAtk: number, battlerDef: number): boolean {
  const ability = AI_GetAbility(battlerDef);
  if (!AI_CanPoisonType(battlerAtk, battlerDef)
    || (G.sideStatuses[GetBattlerSide(battlerDef)] & C.SIDE_STATUS_SAFEGUARD)
    || (G.battleMons[battlerDef].status1 & C.STATUS1_ANY)
    || ability === "ABILITY_IMMUNITY"
    || ability === "ABILITY_COMATOSE"
    || AI_IsAbilityOnSide(battlerDef, "ABILITY_PASTEL_VEIL")
    || (G.battleMons[battlerDef].status1 & C.STATUS1_ANY)
    || IsAbilityStatusProtected(battlerDef)
    || AI_IsTerrainAffected(battlerDef, C.STATUS_FIELD_MISTY_TERRAIN))
    return false;
  return true;
}

/** The battler can be poisoned and has something that benefits from it. */
export function ShouldPoisonSelf(battler: number, ability: string): boolean {
  return AI_CanBePoisoned(battler, battler) && (
    ability === "ABILITY_MARVEL_SCALE"
    || ability === "ABILITY_POISON_HEAL"
    || ability === "ABILITY_QUICK_FEET"
    || ability === "ABILITY_MAGIC_GUARD"
    || (ability === "ABILITY_TOXIC_BOOST" && HasMoveWithSplit(battler, "SPLIT_PHYSICAL"))
    || (ability === "ABILITY_GUTS" && HasMoveWithSplit(battler, "SPLIT_PHYSICAL"))
    || HasMoveEffect(battler, "EFFECT_FACADE")
    || HasMoveEffect(battler, "EFFECT_PSYCHO_SHIFT"));
}

export function AI_CanPoison(battlerAtk: number, battlerDef: number, defAbility: string, move: string,
  partnerMove: string): boolean {
  if (!AI_CanBePoisoned(battlerAtk, battlerDef)
    || AI_GetMoveEffectiveness(move, battlerAtk, battlerDef) === C.AI_EFFECTIVENESS_x0
    || DoesSubstituteBlockMove(battlerAtk, battlerDef, move)
    || PartnerMoveEffectIsStatusSameTarget(BATTLE_PARTNER(battlerAtk), battlerDef, partnerMove))
    return false;
  // Quirk: checks the *target's* ability for Corrosion, not the attacker's.
  else if (defAbility !== "ABILITY_CORROSION"
    && (IS_BATTLER_OF_TYPE(battlerDef, "Poison") || IS_BATTLER_OF_TYPE(battlerDef, "Steel")))
    return false;
  else if (IsValidDoubleBattle(battlerAtk) && AI_GetAbility(BATTLE_PARTNER(battlerDef)) === "ABILITY_PASTEL_VEIL")
    return false;
  return true;
}

function AI_CanBeParalyzed(battler: number, ability: string): boolean {
  if (ability === "ABILITY_LIMBER"
    || IS_BATTLER_OF_TYPE(battler, "Electric")
    || (G.battleMons[battler].status1 & C.STATUS1_ANY)
    || IsAbilityStatusProtected(battler))
    return false;
  return true;
}

export function AI_CanParalyze(battlerAtk: number, battlerDef: number, defAbility: string, move: string,
  partnerMove: string): boolean {
  if (!AI_CanBeParalyzed(battlerDef, defAbility)
    || (move === "MOVE_THUNDER_WAVE" && (IS_BATTLER_OF_TYPE(battlerDef, "Ground")
      || defAbility === "ABILITY_VOLT_ABSORB" || defAbility === "ABILITY_MOTOR_DRIVE"
      || AI_IsAbilityOnSide(battlerDef, "ABILITY_LIGHTNING_ROD")))
    || (G.sideStatuses[GetBattlerSide(battlerDef)] & C.SIDE_STATUS_SAFEGUARD)
    || DoesSubstituteBlockMove(battlerAtk, battlerDef, move)
    || PartnerMoveEffectIsStatusSameTarget(BATTLE_PARTNER(battlerAtk), battlerDef, partnerMove))
    return false;
  return true;
}

export function AI_CanBeConfused(battler: number, ability: string): boolean {
  if ((G.battleMons[battler].status2 & C.STATUS2_CONFUSION)
    || ability === "ABILITY_OWN_TEMPO"
    || (IsBattlerGrounded(battler) && (G.fieldStatuses & C.STATUS_FIELD_MISTY_TERRAIN)))
    return false;
  return true;
}

export function AI_CanConfuse(battlerAtk: number, battlerDef: number, defAbility: string, battlerAtkPartner: number,
  move: string, partnerMove: string): boolean {
  if (!AI_CanBeConfused(battlerDef, defAbility)
    || AI_GetMoveEffectiveness(move, battlerAtk, battlerDef) === C.AI_EFFECTIVENESS_x0
    || (G.sideStatuses[GetBattlerSide(battlerDef)] & C.SIDE_STATUS_SAFEGUARD)
    || DoesSubstituteBlockMove(battlerAtk, battlerDef, move)
    || DoesPartnerHaveSameMoveEffect(battlerAtkPartner, battlerDef, move, partnerMove))
    return false;
  return true;
}

export function AI_CanBeBurned(battler: number, ability: string): boolean {
  if (ability === "ABILITY_WATER_VEIL"
    || ability === "ABILITY_WATER_BUBBLE"
    || IS_BATTLER_OF_TYPE(battler, "Fire")
    || (G.battleMons[battler].status1 & C.STATUS1_ANY)
    || IsAbilityStatusProtected(battler)
    || (G.sideStatuses[GetBattlerSide(battler)] & C.SIDE_STATUS_SAFEGUARD))
    return false;
  return true;
}

export function ShouldBurnSelf(battler: number, ability: string): boolean {
  return AI_CanBeBurned(battler, ability) && (
    ability === "ABILITY_QUICK_FEET"
    || ability === "ABILITY_HEATPROOF"
    || ability === "ABILITY_MAGIC_GUARD"
    || (ability === "ABILITY_FLARE_BOOST" && HasMoveWithSplit(battler, "SPLIT_SPECIAL"))
    || (ability === "ABILITY_GUTS" && HasMoveWithSplit(battler, "SPLIT_PHYSICAL"))
    || HasMoveEffect(battler, "EFFECT_FACADE")
    || HasMoveEffect(battler, "EFFECT_PSYCHO_SHIFT"));
}

export function AI_CanBurn(battlerAtk: number, battlerDef: number, defAbility: string, battlerAtkPartner: number,
  move: string, partnerMove: string): boolean {
  if (!AI_CanBeBurned(battlerDef, defAbility)
    || DoesSubstituteBlockMove(battlerAtk, battlerDef, move)
    || PartnerMoveEffectIsStatusSameTarget(battlerAtkPartner, battlerDef, partnerMove))
    return false;
  return true;
}

/** Genders as in the game (MON_MALE 0, MON_FEMALE 0xFE, MON_GENDERLESS 0xFF) or as BattleMon's "M"/"F"/"N". */
const isGenderless = (g: number | string) => g === "N" || g === C.MON_GENDERLESS;
export function AI_CanBeInfatuated(battlerAtk: number, battlerDef: number, defAbility: string,
  atkGender: number | string, defGender: number | string): boolean {
  if ((G.battleMons[battlerDef].status2 & C.STATUS2_INFATUATION)
    || AI_GetMoveEffectiveness(G.ai.moveConsidered, battlerAtk, battlerDef) === C.AI_EFFECTIVENESS_x0
    || defAbility === "ABILITY_OBLIVIOUS"
    || atkGender === defGender
    || isGenderless(atkGender)
    || isGenderless(defGender)
    || AI_IsAbilityOnSide(battlerDef, "ABILITY_AROMA_VEIL"))
    return false;
  return true;
}

/** 0 = don't try to flinch, 1 = decent idea, 2 = good idea. */
export function ShouldTryToFlinch(battlerAtk: number, battlerDef: number, atkAbility: string, defAbility: string,
  move: string): number {
  const def = G.battleMons[battlerDef];
  if (defAbility === "ABILITY_INNER_FOCUS"
    || DoesSubstituteBlockMove(battlerAtk, battlerDef, move)
    || GetWhoStrikesFirst(battlerAtk, battlerDef, true) === 1) // foe moves first
    return 0;
  else if ((def.status1 & C.STATUS1_SLEEP) && !HasMoveEffect(battlerDef, "EFFECT_SLEEP_TALK")
    && !HasMoveEffect(battlerDef, "EFFECT_SNORE"))
    return 0; // asleep anyway
  else if (atkAbility === "ABILITY_SERENE_GRACE"
    || (def.status1 & C.STATUS1_PARALYSIS)
    || (def.status2 & C.STATUS2_INFATUATION)
    || (def.status2 & C.STATUS2_CONFUSION))
    return 2;
  return 1;
}

export function ShouldTrap(battlerAtk: number, battlerDef: number, _move: string): boolean {
  if (BattlerWillFaintFromSecondaryDamage(battlerDef, G.ai.data.defAbility)) return true; // low HP, taking chip damage
  if (G.ai.aiFlags & C.AI_FLAG_STALL) {
    if (!CanTargetFaintAi(battlerDef, battlerAtk)) return true;
  }
  return false;
}

export function ShouldFakeOut(battlerAtk: number, battlerDef: number, move: string): boolean {
  // Don't lock into Fake Out with a choice item when there's nobody to switch to.
  if (G.ai.data.atkHoldEffect === "HOLD_EFFECT_CHOICE_BAND" && CountUsablePartyMons(battlerAtk) === 0) return false;
  if (G.disableStructs[battlerAtk].isFirstTurn
    && ShouldTryToFlinch(battlerAtk, battlerDef, G.ai.data.atkAbility, G.ai.data.defAbility, move)
    && !DoesSubstituteBlockMove(battlerAtk, battlerDef, move))
    return true;
  return false;
}

function FindMoveUsedXTurnsAgo(battlerId: number, x: number): string {
  let index = G.history.moveHistoryIndex[battlerId];
  for (let i = 0; i < x; i++) {
    if (--index < 0) index = AI_MOVE_HISTORY_COUNT - 1;
  }
  return G.history.moveHistory[battlerId][index];
}

/** Only detectable when Rest was used two turns ago and one sleep turn is left. */
export function IsWakeupTurn(battler: number): boolean {
  return (G.battleMons[battler].status1 & C.STATUS1_SLEEP) === 1 && FindMoveUsedXTurnsAgo(battler, 2) === "MOVE_REST";
}

export function AnyPartyMemberStatused(battlerId: number, checkSoundproof: boolean): boolean {
  const party = partyOf(battlerId);
  for (let i = 0; i < PARTY_SIZE; i++) {
    const mon = monAt(party, i);
    if (checkSoundproof && GetMonAbility(mon) === "ABILITY_SOUNDPROOF") continue;
    if (mon.status !== C.STATUS1_NONE) return true;
  }
  return false;
}

export function GetBattlerSideSpeedAverage(battler: number): number {
  let speed1 = 0, speed2 = 0, numBattlersAlive = 0;
  if (IsBattlerAlive(battler)) {
    speed1 = toU16(GetBattlerTotalSpeedStat(battler));
    numBattlersAlive++;
  }
  if (IsDoubleBattle() && IsBattlerAlive(BATTLE_PARTNER(battler))) {
    speed2 = toU16(GetBattlerTotalSpeedStat(BATTLE_PARTNER(battler)));
    numBattlersAlive++;
  }
  // TODO(port): with nobody alive the game divides by zero (undefined result); 0 here.
  if (numBattlersAlive === 0) return 0;
  return toU16(idiv(speed1 + speed2, numBattlersAlive));
}

export function ShouldUseRecoilMove(battlerAtk: number, battlerDef: number, recoilDmg: number,
  _moveIndex: number): boolean {
  if (recoilDmg >= G.battleMons[battlerAtk].hp // recoil would KO the attacker
    && CountUsablePartyMons(battlerDef) !== 0) {
    // Fine only if it's the one way to KO.
    if (recoilDmg >= G.battleMons[battlerDef].hp && !CanAIFaintTarget(battlerAtk, battlerDef, 0)) return true;
    return false;
  }
  return true;
}

export function ShouldAbsorb(battlerAtk: number, battlerDef: number, move: string, damage: number): boolean {
  // Quirk: speed order is checked against gBattlerTarget, not battlerDef.
  if (move === MOVE_UNAVAILABLE || GetWhoStrikesFirst(battlerAtk, G.battlerTarget, true) === 0) {
    // item use, or the AI moves first
    const arg = toU8(moveArgument(move));
    const healPercent = arg === 0 ? 50 : arg;
    let healDmg = idiv(healPercent * damage, 100);
    if (G.statuses3[battlerAtk] & C.STATUS3_HEAL_BLOCK) healDmg = 0;

    if (CanTargetFaintAi(battlerDef, battlerAtk) && !CanTargetFaintAiWithMod(battlerDef, battlerAtk, healDmg, 0))
      return true; // the heal is what keeps the AI alive
    // Safe from a KO and under 60% HP: encouraged 2 times in 3 (Random() % 3 != 0).
    else if (!CanTargetFaintAi(battlerDef, battlerAtk) && GetHealthPercentage(battlerAtk) < 60 && !G.rng.below(3, 1))
      return true;
  } else {
    // foe moves first
    if (!CanTargetFaintAi(battlerDef, battlerAtk)) return true;
  }
  return false;
}

export function ShouldRecover(battlerAtk: number, battlerDef: number, move: string, healPercent: number): boolean {
  // Quirk: speed order is checked against gBattlerTarget, not battlerDef.
  if (move === MOVE_UNAVAILABLE || GetWhoStrikesFirst(battlerAtk, G.battlerTarget, true) === 0) {
    // Quirk: the "heal amount" is a percentage of the damage this move would deal, not of max HP.
    const damage = G.ai.simulatedDmg[battlerAtk][battlerDef][G.ai.movesetIndex];
    let healAmount = idiv(toU8(healPercent) * damage, 100);
    if (G.statuses3[battlerAtk] & C.STATUS3_HEAL_BLOCK) healAmount = 0;

    if (CanTargetFaintAi(battlerDef, battlerAtk) && !CanTargetFaintAiWithMod(battlerDef, battlerAtk, healAmount, 0))
      return true;
    // Safe from a KO and under 60% HP: encouraged 2 times in 3 (Random() % 3 != 0).
    else if (!CanTargetFaintAi(battlerDef, battlerAtk) && GetHealthPercentage(battlerAtk) < 60 && !G.rng.below(3, 1))
      return true;
  }
  return false;
}

export function ShouldSetScreen(battlerAtk: number, battlerDef: number, moveEffect: string): boolean {
  const atkSide = GetBattlerSide(battlerAtk);
  switch (moveEffect) {
    case "EFFECT_AURORA_VEIL":
      // Only in hail, and only with no screen of its own up.
      if ((G.battleWeather & C.WEATHER_HAIL_ANY)
        && !(G.sideStatuses[atkSide] & (C.SIDE_STATUS_REFLECT | C.SIDE_STATUS_LIGHTSCREEN | C.SIDE_STATUS_AURORA_VEIL)))
        return true;
      break;
    case "EFFECT_REFLECT":
      if (HasMoveWithSplit(battlerDef, "SPLIT_PHYSICAL") && !(G.sideStatuses[atkSide] & C.SIDE_STATUS_REFLECT))
        return true;
      break;
    case "EFFECT_LIGHT_SCREEN":
      if (HasMoveWithSplit(battlerDef, "SPLIT_SPECIAL") && !(G.sideStatuses[atkSide] & C.SIDE_STATUS_LIGHTSCREEN))
        return true;
      break;
  }
  return false;
}

// ---------- Partner logic ----------

export function IsValidDoubleBattle(battlerAtk: number): boolean {
  return IsDoubleBattle()
    && ((IsBattlerAlive(BATTLE_OPPOSITE(battlerAtk)) && IsBattlerAlive(BATTLE_PARTNER(BATTLE_OPPOSITE(battlerAtk))))
      || IsBattlerAlive(BATTLE_PARTNER(battlerAtk)));
}

export function GetAllyChosenMove(): string {
  const partnerBattler = BATTLE_PARTNER(G.battlerAI);
  if (!IsBattlerAlive(partnerBattler) || !IsBattlerAIControlled(partnerBattler)) return "MOVE_NONE";
  else if (partnerBattler > G.battlerAI) return "MOVE_NONE"; // the lower id picks first
  return G.battleMons[partnerBattler].moves[G.battleStruct.chosenMovePositions[partnerBattler]];
}

export function IsTargetingPartner(battlerAtk: number, battlerDef: number): boolean {
  return (battlerAtk & 1) === (battlerDef & 1);
}

export function DoesPartnerHaveSameMoveEffect(battlerAtkPartner: number, battlerDef: number, move: string,
  partnerMove: string): boolean {
  if (!IsDoubleBattle()) return false;
  return gBattleMoves(move).effect === gBattleMoves(partnerMove).effect
    && G.chosenMoveByBattler[battlerAtkPartner] !== "MOVE_NONE"
    && G.battleStruct.moveTarget[battlerAtkPartner] === battlerDef;
}

export function PartnerHasSameMoveEffectWithoutTarget(battlerAtkPartner: number, move: string,
  partnerMove: string): boolean {
  if (!IsDoubleBattle()) return false;
  return gBattleMoves(move).effect === gBattleMoves(partnerMove).effect
    && G.chosenMoveByBattler[battlerAtkPartner] !== "MOVE_NONE";
}

const STATUSING_EFFECTS = new Set([
  "EFFECT_SLEEP", "EFFECT_POISON", "EFFECT_TOXIC", "EFFECT_PARALYZE", "EFFECT_WILL_O_WISP", "EFFECT_YAWN",
]);
export function PartnerMoveEffectIsStatusSameTarget(battlerAtkPartner: number, battlerDef: number,
  partnerMove: string): boolean {
  if (!IsDoubleBattle()) return false;
  return G.chosenMoveByBattler[battlerAtkPartner] !== "MOVE_NONE"
    && G.battleStruct.moveTarget[battlerAtkPartner] === battlerDef
    && STATUSING_EFFECTS.has(gBattleMoves(partnerMove).effect);
}

const WEATHER_EFFECTS = new Set(["EFFECT_SUNNY_DAY", "EFFECT_RAIN_DANCE", "EFFECT_SANDSTORM", "EFFECT_HAIL"]);
export function PartnerMoveEffectIsWeather(battlerAtkPartner: number, partnerMove: string): boolean {
  if (!IsDoubleBattle()) return false;
  return G.chosenMoveByBattler[battlerAtkPartner] !== "MOVE_NONE" && WEATHER_EFFECTS.has(gBattleMoves(partnerMove).effect);
}

const TERRAIN_EFFECTS = new Set([
  "EFFECT_GRASSY_TERRAIN", "EFFECT_MISTY_TERRAIN", "EFFECT_ELECTRIC_TERRAIN", "EFFECT_PSYCHIC_TERRAIN",
]);
export function PartnerMoveEffectIsTerrain(battlerAtkPartner: number, partnerMove: string): boolean {
  if (!IsDoubleBattle()) return false;
  return G.chosenMoveByBattler[battlerAtkPartner] !== "MOVE_NONE" && TERRAIN_EFFECTS.has(gBattleMoves(partnerMove).effect);
}

export function PartnerMoveIs(battlerAtkPartner: number, partnerMove: string, moveCheck: string): boolean {
  if (!IsDoubleBattle()) return false;
  return G.chosenMoveByBattler[battlerAtkPartner] !== "MOVE_NONE" && partnerMove === moveCheck;
}

export function PartnerMoveIsSameAsAttacker(battlerAtkPartner: number, battlerDef: number, move: string,
  partnerMove: string): boolean {
  if (!IsDoubleBattle()) return false;
  return G.chosenMoveByBattler[battlerAtkPartner] !== "MOVE_NONE" && move === partnerMove
    && G.battleStruct.moveTarget[battlerAtkPartner] === battlerDef;
}

export function PartnerMoveIsSameNoTarget(battlerAtkPartner: number, move: string, partnerMove: string): boolean {
  if (!IsDoubleBattle()) return false;
  return G.chosenMoveByBattler[battlerAtkPartner] !== "MOVE_NONE" && move === partnerMove;
}

export function ShouldUseWishAromatherapy(battlerAtk: number, battlerDef: number, move: string): boolean {
  let hasStatus = false;
  let needHealing = false;
  const [firstId, lastId] = GetAIPartyIndexes(battlerAtk);
  // Quirk: the party is picked from gActiveBattler's side, not battlerAtk's.
  const party = GetBattlerSide(G.activeBattler) === B_SIDE_PLAYER ? G.playerParty : G.enemyParty;

  if (CountUsablePartyMons(battlerAtk) === 0
    && (CanTargetFaintAi(battlerDef, battlerAtk) || BattlerWillFaintFromSecondaryDamage(battlerAtk, G.ai.data.atkAbility)))
    return false; // last mon and about to faint

  for (let i = 0; i < PARTY_SIZE; i++) {
    const mon = monAt(party, i);
    const currHp = toU16(mon.hp);
    const maxHp = toU16(mon.maxHP);
    if (!mon.isEgg && currHp > 0) {
      if (idiv(currHp * 100, maxHp) < 65 && i >= firstId && i < lastId) needHealing = true;
      if (mon.status !== C.STATUS1_NONE) {
        if (move !== "MOVE_HEAL_BELL" || GetMonAbility(mon) !== "ABILITY_SOUNDPROOF") hasStatus = true;
      }
    }
  }

  const effect = gBattleMoves(move).effect;
  if (!IsDoubleBattle()) {
    if (effect === "EFFECT_WISH") {
      if (needHealing) return true;
    } else if (effect === "EFFECT_HEAL_BELL") {
      if (hasStatus) return true;
    }
  } else {
    if (effect === "EFFECT_WISH") return ShouldRecover(battlerAtk, battlerDef, move, 50); // no switch-in healing in doubles
    else if (effect === "EFFECT_HEAL_BELL") {
      if (hasStatus) return true;
    }
  }
  return false;
}

// ---------- Party logic ----------

const cloneBattleMon = (m: BattleMon): BattleMon => ({
  ...m, moves: [...m.moves], pp: [...m.pp], statStages: [...m.statStages], ivs: { ...m.ivs },
});

/** Damage `mon` would deal: it is put in battlerAtk's slot for the calculation, then every battler is restored. */
export function AI_CalcPartyMonDamage(move: string, battlerAtk: number, battlerDef: number, mon: PartyMon): number {
  const saved = G.battleMons.map(cloneBattleMon);
  // Fill a fresh copy so the saved battler is never written to.
  G.battleMons[battlerAtk] = cloneBattleMon(G.battleMons[battlerAtk]);
  PokemonToBattleMon(mon, G.battleMons[battlerAtk]);
  const dmg = AI_CalcDamage(move, battlerAtk, battlerDef);
  for (let i = 0; i < MAX_BATTLERS_COUNT; i++) G.battleMons[i] = saved[i];
  return dmg;
}

/** Party mons that could switch in (alive, not an egg, not already on the field). */
export function CountUsablePartyMons(battlerId: number): number {
  const party = partyOf(battlerId);
  let battlerOnField1: number, battlerOnField2: number;
  if (G.battleTypeFlags & C.BATTLE_TYPE_DOUBLE) {
    battlerOnField1 = G.battlerPartyIndexes[battlerId];
    battlerOnField2 = G.battlerPartyIndexes[battlerId ^ C.BIT_FLANK];
  } else {
    battlerOnField1 = G.battlerPartyIndexes[battlerId];
    battlerOnField2 = G.battlerPartyIndexes[battlerId];
  }
  let ret = 0;
  for (let i = 0; i < PARTY_SIZE; i++) {
    const mon = monAt(party, i);
    if (i !== battlerOnField1 && i !== battlerOnField2 && mon.hp !== 0 && mon.species !== "SPECIES_NONE"
      && !isEggMon(mon))
      ret++;
  }
  return ret;
}

export function IsPartyFullyHealedExceptBattler(battlerId: number): boolean {
  const party = partyOf(battlerId);
  for (let i = 0; i < PARTY_SIZE; i++) {
    const mon = monAt(party, i);
    if (i !== G.battlerPartyIndexes[battlerId] && mon.hp !== 0 && mon.species !== "SPECIES_NONE" && !isEggMon(mon)
      && mon.hp < mon.maxHP)
      return false;
  }
  return true;
}

export function PartyHasMoveSplit(battlerId: number, split: string): boolean {
  // Quirk: the party pointer is the battler's own slot (GetBattlerPartyData), so party[i] starts at that slot
  // and runs past the end of the party; slots past the end read as empty here.
  const party = partyOf(battlerId);
  const base = G.battlerPartyIndexes[battlerId];
  for (let i = 0; i < PARTY_SIZE; i++) {
    const mon = monAt(party, base + i);
    if (mon.hp === 0) continue;
    for (let j = 0; j < MAX_MON_MOVES; j++) {
      const move = mon.moves[j];
      const pp = mon.pp[j];
      // Uses the table's split (Photon Geyser etc. aren't special-cased).
      if (pp > 0 && move !== "MOVE_NONE" && gBattleMoves(move).split === split) return true;
    }
  }
  return false;
}

export function SideHasMoveSplit(battlerId: number, split: string): boolean {
  if (IsDoubleBattle()) return HasMoveWithSplit(battlerId, split) || HasMoveWithSplit(BATTLE_PARTNER(battlerId), split);
  return HasMoveWithSplit(battlerId, split);
}

// The AI's rating of each ability (-2..10); abilities not listed rate 0.
const AI_ABILITY_RATINGS: Record<string, number> = {
  ABILITY_ADAPTABILITY: 8, ABILITY_AFTERMATH: 5, ABILITY_AERILATE: 8, ABILITY_AIR_LOCK: 5, ABILITY_ANALYTIC: 5,
  ABILITY_ANGER_POINT: 4, ABILITY_ANTICIPATION: 2, ABILITY_ARENA_TRAP: 9, ABILITY_AROMA_VEIL: 3,
  ABILITY_AURA_BREAK: 3, ABILITY_BAD_DREAMS: 4, ABILITY_BATTERY: 0, ABILITY_BATTLE_ARMOR: 2, ABILITY_BATTLE_BOND: 6,
  ABILITY_BEAST_BOOST: 7, ABILITY_BERSERK: 5, ABILITY_BIG_PECKS: 1, ABILITY_BLAZE: 5, ABILITY_BULLETPROOF: 7,
  ABILITY_CHEEK_POUCH: 4, ABILITY_CHLOROPHYLL: 6, ABILITY_CLEAR_BODY: 4, ABILITY_CLOUD_NINE: 5,
  ABILITY_COLOR_CHANGE: 2, ABILITY_COMATOSE: 6, ABILITY_COMPETITIVE: 5, ABILITY_COMPOUND_EYES: 7,
  ABILITY_CONTRARY: 8, ABILITY_CORROSION: 5, ABILITY_CURSED_BODY: 4, ABILITY_CUTE_CHARM: 2, ABILITY_DAMP: 2,
  ABILITY_DANCER: 5, ABILITY_DARK_AURA: 6, ABILITY_DAZZLING: 5, ABILITY_DEFEATIST: -1, ABILITY_DEFIANT: 5,
  ABILITY_DELTA_STREAM: 10, ABILITY_DESOLATE_LAND: 10, ABILITY_DISGUISE: 8, ABILITY_DOWNLOAD: 7, ABILITY_DRIZZLE: 9,
  ABILITY_DROUGHT: 9, ABILITY_DRY_SKIN: 6, ABILITY_EARLY_BIRD: 4, ABILITY_EFFECT_SPORE: 4,
  ABILITY_ELECTRIC_SURGE: 8, ABILITY_EMERGENCY_EXIT: 3, ABILITY_FAIRY_AURA: 6, ABILITY_FILTER: 6,
  ABILITY_FLAME_BODY: 4, ABILITY_FLARE_BOOST: 5, ABILITY_FLASH_FIRE: 6, ABILITY_FLOWER_GIFT: 4,
  ABILITY_FLOWER_VEIL: 0, ABILITY_FLUFFY: 5, ABILITY_FORECAST: 6, ABILITY_FOREWARN: 2, ABILITY_FRIEND_GUARD: 0,
  ABILITY_FRISK: 3, ABILITY_FULL_METAL_BODY: 4, ABILITY_FUR_COAT: 7, ABILITY_GALE_WINGS: 6, ABILITY_GALVANIZE: 8,
  ABILITY_GLUTTONY: 3, ABILITY_GOOEY: 5, ABILITY_GRASS_PELT: 2, ABILITY_GRASSY_SURGE: 8, ABILITY_GUTS: 6,
  ABILITY_HARVEST: 5, ABILITY_HEALER: 0, ABILITY_HEATPROOF: 5, ABILITY_HEAVY_METAL: -1, ABILITY_HONEY_GATHER: 0,
  ABILITY_HUGE_POWER: 10, ABILITY_HUSTLE: 7, ABILITY_HYDRATION: 4, ABILITY_HYPER_CUTTER: 3, ABILITY_ICE_BODY: 3,
  ABILITY_ILLUMINATE: 0, ABILITY_ILLUSION: 8, ABILITY_IMMUNITY: 4, ABILITY_IMPOSTER: 9, ABILITY_INFILTRATOR: 6,
  ABILITY_INNARDS_OUT: 5, ABILITY_INNER_FOCUS: 2, ABILITY_INSOMNIA: 4, ABILITY_INTIMIDATE: 7,
  ABILITY_IRON_BARBS: 6, ABILITY_IRON_FIST: 6, ABILITY_JUSTIFIED: 4, ABILITY_KEEN_EYE: 1, ABILITY_KLUTZ: -1,
  ABILITY_LEAF_GUARD: 2, ABILITY_LEVITATE: 7, ABILITY_LIGHT_METAL: 2, ABILITY_LIGHTNING_ROD: 7, ABILITY_LIMBER: 3,
  ABILITY_LIQUID_OOZE: 3, ABILITY_LIQUID_VOICE: 5, ABILITY_LONG_REACH: 3, ABILITY_MAGIC_BOUNCE: 9,
  ABILITY_MAGIC_GUARD: 9, ABILITY_MAGICIAN: 3, ABILITY_MAGMA_ARMOR: 1, ABILITY_MAGNET_PULL: 9,
  ABILITY_MARVEL_SCALE: 5, ABILITY_MEGA_LAUNCHER: 7, ABILITY_MERCILESS: 4, ABILITY_MINUS: 0, ABILITY_MISTY_SURGE: 8,
  ABILITY_MOLD_BREAKER: 7, ABILITY_MOODY: 10, ABILITY_MOTOR_DRIVE: 6, ABILITY_MOXIE: 7, ABILITY_MULTISCALE: 8,
  ABILITY_MULTITYPE: 8, ABILITY_MUMMY: 5, ABILITY_NATURAL_CURE: 7, ABILITY_NEUROFORCE: 6, ABILITY_NO_GUARD: 8,
  ABILITY_NORMALIZE: -1, ABILITY_OBLIVIOUS: 2, ABILITY_OVERCOAT: 5, ABILITY_OVERGROW: 5, ABILITY_OWN_TEMPO: 3,
  ABILITY_PARENTAL_BOND: 10, ABILITY_PICKUP: 1, ABILITY_PICKPOCKET: 3, ABILITY_PIXILATE: 8, ABILITY_PLUS: 0,
  ABILITY_POISON_HEAL: 8, ABILITY_POISON_POINT: 4, ABILITY_POISON_TOUCH: 4, ABILITY_POWER_CONSTRUCT: 10,
  ABILITY_POWER_OF_ALCHEMY: 0, ABILITY_PRANKSTER: 8, ABILITY_PRESSURE: 5, ABILITY_PRIMORDIAL_SEA: 10,
  ABILITY_PRISM_ARMOR: 6, ABILITY_PROTEAN: 8, ABILITY_PSYCHIC_SURGE: 8, ABILITY_PURE_POWER: 10,
  ABILITY_QUEENLY_MAJESTY: 6, ABILITY_QUICK_FEET: 5, ABILITY_RAIN_DISH: 3, ABILITY_RATTLED: 3, ABILITY_RECEIVER: 0,
  ABILITY_RECKLESS: 6, ABILITY_REFRIGERATE: 8, ABILITY_REGENERATOR: 8, ABILITY_RIVALRY: 1, ABILITY_RKS_SYSTEM: 8,
  ABILITY_ROCK_HEAD: 5, ABILITY_ROUGH_SKIN: 6, ABILITY_RUN_AWAY: 0, ABILITY_SAND_FORCE: 4, ABILITY_SAND_RUSH: 6,
  ABILITY_SAND_STREAM: 9, ABILITY_SAND_VEIL: 3, ABILITY_SAP_SIPPER: 7, ABILITY_SCHOOLING: 6, ABILITY_SCRAPPY: 6,
  ABILITY_SERENE_GRACE: 8, ABILITY_SHADOW_SHIELD: 8, ABILITY_SHADOW_TAG: 10, ABILITY_SHED_SKIN: 7,
  ABILITY_SHEER_FORCE: 8, ABILITY_SHELL_ARMOR: 2, ABILITY_SHIELD_DUST: 5, ABILITY_SHIELDS_DOWN: 6,
  ABILITY_SIMPLE: 8, ABILITY_SKILL_LINK: 7, ABILITY_SLOW_START: -2, ABILITY_SLUSH_RUSH: 5, ABILITY_SNIPER: 3,
  ABILITY_SNOW_CLOAK: 3, ABILITY_SNOW_WARNING: 8, ABILITY_SOLAR_POWER: 3, ABILITY_SOLID_ROCK: 6,
  ABILITY_SOUL_HEART: 7, ABILITY_SOUNDPROOF: 4, ABILITY_SPEED_BOOST: 9, ABILITY_STAKEOUT: 6, ABILITY_STALL: -1,
  ABILITY_STAMINA: 6, ABILITY_STANCE_CHANGE: 10, ABILITY_STATIC: 4, ABILITY_STEADFAST: 2, ABILITY_STEELWORKER: 6,
  ABILITY_STENCH: 1, ABILITY_STICKY_HOLD: 3, ABILITY_STORM_DRAIN: 7, ABILITY_STRONG_JAW: 6, ABILITY_STURDY: 6,
  ABILITY_SUCTION_CUPS: 2, ABILITY_SUPER_LUCK: 3, ABILITY_SURGE_SURFER: 4, ABILITY_SWARM: 5, ABILITY_SWEET_VEIL: 4,
  ABILITY_SWIFT_SWIM: 6, ABILITY_SYMBIOSIS: 0, ABILITY_SYNCHRONIZE: 4, ABILITY_TANGLED_FEET: 2,
  ABILITY_TANGLING_HAIR: 5, ABILITY_TECHNICIAN: 8, ABILITY_TELEPATHY: 0, ABILITY_TERAVOLT: 7, ABILITY_THICK_FAT: 7,
  ABILITY_TINTED_LENS: 7, ABILITY_TORRENT: 5, ABILITY_TOXIC_BOOST: 6, ABILITY_TOUGH_CLAWS: 7, ABILITY_TRACE: 6,
  ABILITY_TRIAGE: 7, ABILITY_TRUANT: -2, ABILITY_TURBOBLAZE: 7, ABILITY_UNAWARE: 6, ABILITY_UNBURDEN: 7,
  ABILITY_UNNERVE: 3, ABILITY_VICTORY_STAR: 6, ABILITY_VITAL_SPIRIT: 4, ABILITY_VOLT_ABSORB: 7,
  ABILITY_WATER_ABSORB: 7, ABILITY_WATER_BUBBLE: 8, ABILITY_WATER_COMPACTION: 4, ABILITY_WATER_VEIL: 4,
  ABILITY_WEAK_ARMOR: 2, ABILITY_WHITE_SMOKE: 4, ABILITY_WIMP_OUT: 3, ABILITY_WONDER_GUARD: 10,
  ABILITY_WONDER_SKIN: 4, ABILITY_ZEN_MODE: -1, ABILITY_INTREPID_SWORD: 3, ABILITY_DAUNTLESS_SHIELD: 3,
  ABILITY_BALL_FETCH: 0, ABILITY_COTTON_DOWN: 3, ABILITY_MIRROR_ARMOR: 6, ABILITY_GULP_MISSILE: 3,
  ABILITY_STALWART: 2, ABILITY_PROPELLER_TAIL: 2, ABILITY_STEAM_ENGINE: 3, ABILITY_PUNK_ROCK: 2,
  ABILITY_SAND_SPIT: 5, ABILITY_ICE_SCALES: 7, ABILITY_RIPEN: 4, ABILITY_ICE_FACE: 4, ABILITY_POWER_SPOT: 2,
  ABILITY_MIMICRY: 2, ABILITY_SCREEN_CLEANER: 3, ABILITY_NEUTRALIZING_GAS: 5, ABILITY_HUNGER_SWITCH: 2,
  ABILITY_PASTEL_VEIL: 4, ABILITY_STEELY_SPIRIT: 2, ABILITY_PERISH_BODY: -1, ABILITY_WANDERING_SPIRIT: 2,
  ABILITY_GORILLA_TACTICS: 4,
};

export function IsAbilityOfRating(ability: string, rating: number): boolean {
  return GetAbilityRating(ability) >= rating;
}

export function GetAbilityRating(ability: string): number {
  return AI_ABILITY_RATINGS[ability] ?? 0;
}

// ITEM_EXPANSION is on in Inclement (see PORTING.md), so Focus Sash is in this list and Micle Berry is a stat berry.
const RECYCLE_ENCOURAGED_ITEMS = new Set([
  "ITEM_CHESTO_BERRY", "ITEM_LUM_BERRY", "ITEM_STARF_BERRY", "ITEM_SITRUS_BERRY", "ITEM_MICLE_BERRY",
  "ITEM_CUSTAP_BERRY", "ITEM_MENTAL_HERB", "ITEM_BERRY_JUICE", "ITEM_FOCUS_SASH",
]);

/** The berry is assumed to be held on purpose, so its benefit isn't checked. Lansat is left out. */
export function IsStatBoostingBerry(item: string): boolean {
  switch (item) {
    case "ITEM_LIECHI_BERRY":
    case "ITEM_GANLON_BERRY":
    case "ITEM_SALAC_BERRY":
    case "ITEM_PETAYA_BERRY":
    case "ITEM_APICOT_BERRY":
    case "ITEM_STARF_BERRY":
    case "ITEM_MICLE_BERRY":
      return true;
    default:
      return false;
  }
}

export function ShouldRestoreHpBerry(battlerAtk: number, item: string): boolean {
  switch (item) {
    case "ITEM_ORAN_BERRY":
      return G.battleMons[battlerAtk].maxHP <= 50; // only worth it early on
    case "ITEM_SITRUS_BERRY":
    case "ITEM_FIGY_BERRY":
    case "ITEM_WIKI_BERRY":
    case "ITEM_MAGO_BERRY":
    case "ITEM_AGUAV_BERRY":
    case "ITEM_IAPAPA_BERRY":
      return true;
    default:
      return false;
  }
}

export function IsRecycleEncouragedItem(item: string): boolean {
  return RECYCLE_ENCOURAGED_ITEMS.has(item);
}

// ---------- Score increases ----------
// The C versions take `s16 *score` and add to it; these take the score and return the new score.

const STAT_UP_2_STAGE = 8;
const STAT_UP_STAGE = 10;

/** Takes the current score and returns the new one (the C adds to `*score`). */
export function IncreaseStatUpScore(battlerAtk: number, battlerDef: number, statId: number, score: number): number {
  const d = G.ai.data;
  const atk = G.battleMons[battlerAtk];
  if (CanTargetFaintAi(battlerDef, battlerAtk)) return score;
  if (d.atkAbility === "ABILITY_CONTRARY") return score;
  if (GetHealthPercentage(battlerAtk) < 80 && AI_RandLessThan(128)) return score;
  // Damaging moves already get their boost from AI_TryToFaint / PreferStrongestMove.
  if ((G.ai.aiFlags & C.AI_FLAG_TRY_TO_FAINT) && CanAIFaintTarget(battlerAtk, battlerDef, 0)) return score;

  // Set up on a sleeping foe, within reason.
  if ((G.battleMons[battlerDef].status1 & C.STATUS1_SLEEP) && atk.statStages[toU8(statId)] < STAT_UP_2_STAGE)
    score += 5;

  // Quirk: every "+1" branch below is `*(score)++` in the game, which moves the pointer and leaves the score
  // unchanged, so those branches add nothing.
  switch (toU8(statId)) {
    case STAT_ATK:
      if (HasMoveWithSplit(battlerAtk, "SPLIT_PHYSICAL") && GetHealthPercentage(battlerAtk) > 40) {
        if (atk.statStages[STAT_ATK] < STAT_UP_2_STAGE) score += 2;
        else if (atk.statStages[STAT_ATK] < STAT_UP_STAGE) { /* +1 lost (quirk) */ }
      }
      if (HasMoveEffect(battlerAtk, "EFFECT_FOUL_PLAY")) { /* +1 lost (quirk) */ }
      break;
    case STAT_DEF:
      if ((HasMoveWithSplit(battlerDef, "SPLIT_PHYSICAL") || IS_MOVE_PHYSICAL(G.lastMoves[battlerDef]))
        && GetHealthPercentage(battlerAtk) > 70) {
        if (atk.statStages[STAT_DEF] < STAT_UP_2_STAGE) score += 2;
        else if (atk.statStages[STAT_DEF] < STAT_UP_STAGE) { /* +1 lost (quirk) */ }
      }
      break;
    case STAT_SPEED:
      if (IsAiFaster(C.AI_CHECK_SLOWER)) {
        if (atk.statStages[STAT_SPEED] < STAT_UP_2_STAGE) score += 2;
        else if (atk.statStages[STAT_SPEED] < STAT_UP_STAGE) { /* +1 lost (quirk) */ }
      }
      break;
    case STAT_SPATK:
      if (HasMoveWithSplit(battlerAtk, "SPLIT_SPECIAL") && GetHealthPercentage(battlerAtk) > 40) {
        if (atk.statStages[STAT_SPATK] < STAT_UP_2_STAGE) score += 2;
        else if (atk.statStages[STAT_SPATK] < STAT_UP_STAGE) { /* +1 lost (quirk) */ }
      }
      break;
    case STAT_SPDEF:
      if ((HasMoveWithSplit(battlerDef, "SPLIT_SPECIAL") || IS_MOVE_SPECIAL(G.lastMoves[battlerDef]))
        && GetHealthPercentage(battlerAtk) > 70) {
        if (atk.statStages[STAT_SPDEF] < STAT_UP_2_STAGE) score += 2;
        else if (atk.statStages[STAT_SPDEF] < STAT_UP_STAGE) { /* +1 lost (quirk) */ }
      }
      break;
    case STAT_ACC:
      if (HasMoveWithLowAccuracy(battlerAtk, battlerDef, 80, true, d.atkAbility, d.defAbility, d.atkHoldEffect,
        d.defHoldEffect))
        score += 2; // a move under 80% accuracy
      else if (HasMoveWithLowAccuracy(battlerAtk, battlerDef, 90, true, d.atkAbility, d.defAbility, d.atkHoldEffect,
        d.defHoldEffect)) { /* +1 lost (quirk) */ }
      break;
    case STAT_EVASION:
      if (!BattlerWillFaintFromWeather(battlerAtk, d.atkAbility)) {
        if (!GetBattlerSecondaryDamage(battlerAtk) && !(G.statuses3[battlerAtk] & C.STATUS3_ROOTED)) score += 2;
        else { /* +1 lost (quirk) */ }
      }
      break;
  }
  return score;
}

/** Takes the current score and returns the new one (the C adds to `*score`). */
export function IncreasePoisonScore(battlerAtk: number, battlerDef: number, move: string, score: number): number {
  const d = G.ai.data;
  if ((G.ai.aiFlags & C.AI_FLAG_TRY_TO_FAINT) && CanAIFaintTarget(battlerAtk, battlerDef, 0)) return score;
  if (AI_CanPoison(battlerAtk, battlerDef, d.defAbility, move, d.partnerMove) && GetHealthPercentage(battlerDef) > 20) {
    if (!HasDamagingMove(battlerDef)) score += 2;
    if ((G.ai.aiFlags & C.AI_FLAG_STALL) && HasMoveEffect(battlerAtk, "EFFECT_PROTECT")) score++; // stalling
    if (HasMoveEffect(battlerAtk, "EFFECT_VENOSHOCK")
      || HasMoveEffect(battlerAtk, "EFFECT_HEX")
      || HasMoveEffect(battlerAtk, "EFFECT_VENOM_DRENCH")
      || d.atkAbility === "ABILITY_MERCILESS")
      score += 2;
    else { /* Quirk: `*(score)++` moves the pointer; the +1 is lost. */ }
  }
  return score;
}

/** Takes the current score and returns the new one (the C adds to `*score`). */
export function IncreaseBurnScore(battlerAtk: number, battlerDef: number, move: string, score: number): number {
  const d = G.ai.data;
  if ((G.ai.aiFlags & C.AI_FLAG_TRY_TO_FAINT) && CanAIFaintTarget(battlerAtk, battlerDef, 0)) return score;
  if (AI_CanBurn(battlerAtk, battlerDef, d.defAbility, d.battlerAtkPartner, move, d.partnerMove)) {
    score++;
    if (HasMoveWithSplit(battlerDef, "SPLIT_PHYSICAL")) {
      if (CanTargetFaintAi(battlerDef, battlerAtk)) score += 2; // burn to survive
    }
    if (HasMoveEffect(battlerAtk, "EFFECT_HEX") || HasMoveEffect(d.battlerAtkPartner, "EFFECT_HEX")) score++;
  }
  return score;
}

/** Takes the current score and returns the new one (the C adds to `*score`). */
export function IncreaseParalyzeScore(battlerAtk: number, battlerDef: number, move: string, score: number): number {
  const d = G.ai.data;
  if ((G.ai.aiFlags & C.AI_FLAG_TRY_TO_FAINT) && CanAIFaintTarget(battlerAtk, battlerDef, 0)) return score;
  if (AI_CanParalyze(battlerAtk, battlerDef, d.defAbility, move, d.partnerMove)) {
    // Quirk: the speeds are stored in u8s, so stats above 255 wrap around.
    const atkSpeed = toU8(GetBattlerTotalSpeedStat(battlerAtk));
    const defSpeed = toU8(GetBattlerTotalSpeedStat(battlerDef));
    if ((defSpeed >= atkSpeed && Math.floor(defSpeed / 2) < atkSpeed) // paralysis lets the AI outspeed
      || HasMoveEffect(battlerAtk, "EFFECT_HEX")
      || HasMoveEffect(battlerAtk, "EFFECT_FLINCH_HIT")
      || (G.battleMons[battlerDef].status2 & C.STATUS2_INFATUATION)
      || (G.battleMons[battlerDef].status2 & C.STATUS2_CONFUSION))
      score += 4;
    else
      score += 2;
  }
  return score;
}

/** Takes the current score and returns the new one (the C adds to `*score`). */
export function IncreaseSleepScore(battlerAtk: number, battlerDef: number, move: string, score: number): number {
  const d = G.ai.data;
  if ((G.ai.aiFlags & C.AI_FLAG_TRY_TO_FAINT) && CanAIFaintTarget(battlerAtk, battlerDef, 0)) return score;
  if (AI_CanPutToSleep(battlerAtk, battlerDef, d.defAbility, move, d.partnerMove)) score += 3;
  else return score;

  if (AI_RandLessThan(128)) score += 2;
  if ((HasMoveEffect(battlerAtk, "EFFECT_DREAM_EATER") || HasMoveEffect(battlerAtk, "EFFECT_NIGHTMARE"))
    && !(HasMoveEffect(battlerDef, "EFFECT_SNORE") || HasMoveEffect(battlerDef, "EFFECT_SLEEP_TALK")))
    score++;
  if (HasMoveEffect(battlerAtk, "EFFECT_HEX") || HasMoveEffect(d.battlerAtkPartner, "EFFECT_HEX")) score++;
  return score;
}

/** Takes the current score and returns the new one (the C adds to `*score`). */
export function IncreaseConfusionScore(battlerAtk: number, battlerDef: number, move: string, score: number): number {
  const d = G.ai.data;
  if ((G.ai.aiFlags & C.AI_FLAG_TRY_TO_FAINT) && CanAIFaintTarget(battlerAtk, battlerDef, 0)) return score;
  if (AI_CanConfuse(battlerAtk, battlerDef, d.defAbility, d.battlerAtkPartner, move, d.partnerMove)
    && d.defHoldEffect !== "HOLD_EFFECT_CURE_CONFUSION"
    && d.defHoldEffect !== "HOLD_EFFECT_CURE_STATUS"
    && (gBattleMoves(move).secondaryEffectChance >= 30 || gBattleMoves(move).split === "SPLIT_STATUS")) {
    if ((G.battleMons[battlerDef].status1 & C.STATUS1_PARALYSIS)
      || (G.battleMons[battlerDef].status2 & C.STATUS2_INFATUATION)
      || (d.atkAbility === "ABILITY_SERENE_GRACE" && HasMoveEffect(battlerAtk, "EFFECT_FLINCH_HIT")))
      score += 3;
    else
      score += 2;
  }
  return score;
}

export function AI_MoveMakesContact(ability: string, holdEffect: string, move: string): boolean {
  return moveHasFlag(move, "FLAG_MAKES_CONTACT")
    && ability !== "ABILITY_LONG_REACH"
    && holdEffect !== "HOLD_EFFECT_PROTECTIVE_PADS";
}
