// battle_ai_util.c, first half (up to GetMovesArray): the AI's knowledge of the foe, damage guesses, accuracy,
// weather/terrain checks and stat-stage helpers. The second half is util_b.ts; util.ts re-exports both.

import {
  G, C, MAX_MON_MOVES, STAT_ATK, STAT_DEF, STAT_SPATK, STAT_SPDEF, STAT_ACC, STAT_EVASION, DEFAULT_STAT_STAGE,
  MIN_STAT_STAGE, MAX_STAT_STAGE, BATTLE_PARTNER, GetBattlerPosition, IsBattlerAlive, IsDoubleBattle, gBitTable,
  idiv, toU8, toU16,
} from "./state.ts";
import { gBattleMoves, gBaseStats, moveHasFlag } from "./data.ts";
import {
  GetBattlerAbility, GetBattlerHoldEffect, CalcTypeEffectivenessMultiplier, CalculateMoveDamage,
  GetInverseCritChance, CalcCritChanceStage, GetWhoStrikesFirst, GetMovePriority, SetTypeBeforeUsingMove,
  GetBattleMoveSplit, CheckMoveLimitations, IsAbilityPreventingEscape, GetIllusionMonPtr, GetBattlerTurnOrderNum,
  IS_MOVE_PHYSICAL, IS_MOVE_STATUS, IS_BATTLER_OF_TYPE, GET_MOVE_TYPE, WEATHER_HAS_EFFECT, gAccuracyStageRatios,
} from "./bridge.ts";
import { GetMovesArray, HasMove, HasMoveEffect, HasMoveWithType, HasMoveWithSplit } from "./util_b.ts";

// ---------- header #defines ----------

/** IsAiFaster(AI_CHECK_FASTER): is the AI's battler faster. */
export const AI_CHECK_FASTER = 0;
/** IsAiFaster(AI_CHECK_SLOWER): is the target faster. */
export const AI_CHECK_SLOWER = 1;

/** MOVE_UNAVAILABLE (0xFFFF): the C compares move slots against it. */
const MOVE_UNAVAILABLE = "MOVE_UNAVAILABLE";
const isRealMove = (m: string) => m !== "MOVE_NONE" && m !== MOVE_UNAVAILABLE;

// NUM_BATTLE_STATS is `NUM_STATS + 2` = 8 in the game. constants.json has it as 2 (it lost NUM_STATS), so it is
// spelled out here.
const NUM_BATTLE_STATS = 8;

/** UQ_4_12(n): the 4.12 fixed-point scale CalcTypeEffectivenessMultiplier returns (1.0 = 4096). */
const UQ_4_12 = (n: number) => toU16(n * 4096);

/** The game's per-AI copy of the real data of a player battler while SetBattlerData masks it (AI_THINKING_STRUCT->saved). */
interface AiSavedBattleMon {
  ability: string;
  heldItem: string;
  species: string;
  moves: string[];
}
// AiThinking in state.ts has no `saved` field; it only lives between a Save/Restore pair, so it is kept here.
const sSaved: AiSavedBattleMon[] = Array.from({ length: 4 }, () => ({
  ability: "ABILITY_NONE", heldItem: "ITEM_NONE", species: "SPECIES_NONE", moves: ["MOVE_NONE", "MOVE_NONE", "MOVE_NONE", "MOVE_NONE"],
}));

// ---------- static tables (used by util_b.ts) ----------

/** sAiAbilityRatings: abilities not listed rate 0. */
export const sAiAbilityRatings: Readonly<Record<string, number>> = {
  ABILITY_ADAPTABILITY: 8, ABILITY_AFTERMATH: 5, ABILITY_AERILATE: 8, ABILITY_AIR_LOCK: 5, ABILITY_ANALYTIC: 5,
  ABILITY_ANGER_POINT: 4, ABILITY_ANTICIPATION: 2, ABILITY_ARENA_TRAP: 9, ABILITY_AROMA_VEIL: 3, ABILITY_AURA_BREAK: 3,
  ABILITY_BAD_DREAMS: 4, ABILITY_BATTERY: 0, ABILITY_BATTLE_ARMOR: 2, ABILITY_BATTLE_BOND: 6, ABILITY_BEAST_BOOST: 7,
  ABILITY_BERSERK: 5, ABILITY_BIG_PECKS: 1, ABILITY_BLAZE: 5, ABILITY_BULLETPROOF: 7, ABILITY_CHEEK_POUCH: 4,
  ABILITY_CHLOROPHYLL: 6, ABILITY_CLEAR_BODY: 4, ABILITY_CLOUD_NINE: 5, ABILITY_COLOR_CHANGE: 2, ABILITY_COMATOSE: 6,
  ABILITY_COMPETITIVE: 5, ABILITY_COMPOUND_EYES: 7, ABILITY_CONTRARY: 8, ABILITY_CORROSION: 5, ABILITY_CURSED_BODY: 4,
  ABILITY_CUTE_CHARM: 2, ABILITY_DAMP: 2, ABILITY_DANCER: 5, ABILITY_DARK_AURA: 6, ABILITY_DAZZLING: 5,
  ABILITY_DEFEATIST: -1, ABILITY_DEFIANT: 5, ABILITY_DELTA_STREAM: 10, ABILITY_DESOLATE_LAND: 10, ABILITY_DISGUISE: 8,
  ABILITY_DOWNLOAD: 7, ABILITY_DRIZZLE: 9, ABILITY_DROUGHT: 9, ABILITY_DRY_SKIN: 6, ABILITY_EARLY_BIRD: 4,
  ABILITY_EFFECT_SPORE: 4, ABILITY_ELECTRIC_SURGE: 8, ABILITY_EMERGENCY_EXIT: 3, ABILITY_FAIRY_AURA: 6,
  ABILITY_FILTER: 6, ABILITY_FLAME_BODY: 4, ABILITY_FLARE_BOOST: 5, ABILITY_FLASH_FIRE: 6, ABILITY_FLOWER_GIFT: 4,
  ABILITY_FLOWER_VEIL: 0, ABILITY_FLUFFY: 5, ABILITY_FORECAST: 6, ABILITY_FOREWARN: 2, ABILITY_FRIEND_GUARD: 0,
  ABILITY_FRISK: 3, ABILITY_FULL_METAL_BODY: 4, ABILITY_FUR_COAT: 7, ABILITY_GALE_WINGS: 6, ABILITY_GALVANIZE: 8,
  ABILITY_GLUTTONY: 3, ABILITY_GOOEY: 5, ABILITY_GRASS_PELT: 2, ABILITY_GRASSY_SURGE: 8, ABILITY_GUTS: 6,
  ABILITY_HARVEST: 5, ABILITY_HEALER: 0, ABILITY_HEATPROOF: 5, ABILITY_HEAVY_METAL: -1, ABILITY_HONEY_GATHER: 0,
  ABILITY_HUGE_POWER: 10, ABILITY_HUSTLE: 7, ABILITY_HYDRATION: 4, ABILITY_HYPER_CUTTER: 3, ABILITY_ICE_BODY: 3,
  ABILITY_ILLUMINATE: 0, ABILITY_ILLUSION: 8, ABILITY_IMMUNITY: 4, ABILITY_IMPOSTER: 9, ABILITY_INFILTRATOR: 6,
  ABILITY_INNARDS_OUT: 5, ABILITY_INNER_FOCUS: 2, ABILITY_INSOMNIA: 4, ABILITY_INTIMIDATE: 7, ABILITY_IRON_BARBS: 6,
  ABILITY_IRON_FIST: 6, ABILITY_JUSTIFIED: 4, ABILITY_KEEN_EYE: 1, ABILITY_KLUTZ: -1, ABILITY_LEAF_GUARD: 2,
  ABILITY_LEVITATE: 7, ABILITY_LIGHT_METAL: 2, ABILITY_LIGHTNING_ROD: 7, ABILITY_LIMBER: 3, ABILITY_LIQUID_OOZE: 3,
  ABILITY_LIQUID_VOICE: 5, ABILITY_LONG_REACH: 3, ABILITY_MAGIC_BOUNCE: 9, ABILITY_MAGIC_GUARD: 9, ABILITY_MAGICIAN: 3,
  ABILITY_MAGMA_ARMOR: 1, ABILITY_MAGNET_PULL: 9, ABILITY_MARVEL_SCALE: 5, ABILITY_MEGA_LAUNCHER: 7, ABILITY_MERCILESS: 4,
  ABILITY_MINUS: 0, ABILITY_MISTY_SURGE: 8, ABILITY_MOLD_BREAKER: 7, ABILITY_MOODY: 10, ABILITY_MOTOR_DRIVE: 6,
  ABILITY_MOXIE: 7, ABILITY_MULTISCALE: 8, ABILITY_MULTITYPE: 8, ABILITY_MUMMY: 5, ABILITY_NATURAL_CURE: 7,
  ABILITY_NEUROFORCE: 6, ABILITY_NO_GUARD: 8, ABILITY_NORMALIZE: -1, ABILITY_OBLIVIOUS: 2, ABILITY_OVERCOAT: 5,
  ABILITY_OVERGROW: 5, ABILITY_OWN_TEMPO: 3, ABILITY_PARENTAL_BOND: 10, ABILITY_PICKUP: 1, ABILITY_PICKPOCKET: 3,
  ABILITY_PIXILATE: 8, ABILITY_PLUS: 0, ABILITY_POISON_HEAL: 8, ABILITY_POISON_POINT: 4, ABILITY_POISON_TOUCH: 4,
  ABILITY_POWER_CONSTRUCT: 10, ABILITY_POWER_OF_ALCHEMY: 0, ABILITY_PRANKSTER: 8, ABILITY_PRESSURE: 5, ABILITY_PRIMORDIAL_SEA: 10,
  ABILITY_PRISM_ARMOR: 6, ABILITY_PROTEAN: 8, ABILITY_PSYCHIC_SURGE: 8, ABILITY_PURE_POWER: 10, ABILITY_QUEENLY_MAJESTY: 6,
  ABILITY_QUICK_FEET: 5, ABILITY_RAIN_DISH: 3, ABILITY_RATTLED: 3, ABILITY_RECEIVER: 0, ABILITY_RECKLESS: 6,
  ABILITY_REFRIGERATE: 8, ABILITY_REGENERATOR: 8, ABILITY_RIVALRY: 1, ABILITY_RKS_SYSTEM: 8, ABILITY_ROCK_HEAD: 5,
  ABILITY_ROUGH_SKIN: 6, ABILITY_RUN_AWAY: 0, ABILITY_SAND_FORCE: 4, ABILITY_SAND_RUSH: 6, ABILITY_SAND_STREAM: 9,
  ABILITY_SAND_VEIL: 3, ABILITY_SAP_SIPPER: 7, ABILITY_SCHOOLING: 6, ABILITY_SCRAPPY: 6, ABILITY_SERENE_GRACE: 8,
  ABILITY_SHADOW_SHIELD: 8, ABILITY_SHADOW_TAG: 10, ABILITY_SHED_SKIN: 7, ABILITY_SHEER_FORCE: 8, ABILITY_SHELL_ARMOR: 2,
  ABILITY_SHIELD_DUST: 5, ABILITY_SHIELDS_DOWN: 6, ABILITY_SIMPLE: 8, ABILITY_SKILL_LINK: 7, ABILITY_SLOW_START: -2,
  ABILITY_SLUSH_RUSH: 5, ABILITY_SNIPER: 3, ABILITY_SNOW_CLOAK: 3, ABILITY_SNOW_WARNING: 8, ABILITY_SOLAR_POWER: 3,
  ABILITY_SOLID_ROCK: 6, ABILITY_SOUL_HEART: 7, ABILITY_SOUNDPROOF: 4, ABILITY_SPEED_BOOST: 9, ABILITY_STAKEOUT: 6,
  ABILITY_STALL: -1, ABILITY_STAMINA: 6, ABILITY_STANCE_CHANGE: 10, ABILITY_STATIC: 4, ABILITY_STEADFAST: 2,
  ABILITY_STEELWORKER: 6, ABILITY_STENCH: 1, ABILITY_STICKY_HOLD: 3, ABILITY_STORM_DRAIN: 7, ABILITY_STRONG_JAW: 6,
  ABILITY_STURDY: 6, ABILITY_SUCTION_CUPS: 2, ABILITY_SUPER_LUCK: 3, ABILITY_SURGE_SURFER: 4, ABILITY_SWARM: 5,
  ABILITY_SWEET_VEIL: 4, ABILITY_SWIFT_SWIM: 6, ABILITY_SYMBIOSIS: 0, ABILITY_SYNCHRONIZE: 4, ABILITY_TANGLED_FEET: 2,
  ABILITY_TANGLING_HAIR: 5, ABILITY_TECHNICIAN: 8, ABILITY_TELEPATHY: 0, ABILITY_TERAVOLT: 7, ABILITY_THICK_FAT: 7,
  ABILITY_TINTED_LENS: 7, ABILITY_TORRENT: 5, ABILITY_TOXIC_BOOST: 6, ABILITY_TOUGH_CLAWS: 7, ABILITY_TRACE: 6,
  ABILITY_TRIAGE: 7, ABILITY_TRUANT: -2, ABILITY_TURBOBLAZE: 7, ABILITY_UNAWARE: 6, ABILITY_UNBURDEN: 7,
  ABILITY_UNNERVE: 3, ABILITY_VICTORY_STAR: 6, ABILITY_VITAL_SPIRIT: 4, ABILITY_VOLT_ABSORB: 7, ABILITY_WATER_ABSORB: 7,
  ABILITY_WATER_BUBBLE: 8, ABILITY_WATER_COMPACTION: 4, ABILITY_WATER_VEIL: 4, ABILITY_WEAK_ARMOR: 2, ABILITY_WHITE_SMOKE: 4,
  ABILITY_WIMP_OUT: 3, ABILITY_WONDER_GUARD: 10, ABILITY_WONDER_SKIN: 4, ABILITY_ZEN_MODE: -1, ABILITY_INTREPID_SWORD: 3,
  ABILITY_DAUNTLESS_SHIELD: 3, ABILITY_BALL_FETCH: 0, ABILITY_COTTON_DOWN: 3, ABILITY_MIRROR_ARMOR: 6, ABILITY_GULP_MISSILE: 3,
  ABILITY_STALWART: 2, ABILITY_PROPELLER_TAIL: 2, ABILITY_STEAM_ENGINE: 3, ABILITY_PUNK_ROCK: 2, ABILITY_SAND_SPIT: 5,
  ABILITY_ICE_SCALES: 7, ABILITY_RIPEN: 4, ABILITY_ICE_FACE: 4, ABILITY_POWER_SPOT: 2, ABILITY_MIMICRY: 2,
  ABILITY_SCREEN_CLEANER: 3, ABILITY_NEUTRALIZING_GAS: 5, ABILITY_HUNGER_SWITCH: 2, ABILITY_PASTEL_VEIL: 4,
  ABILITY_STEELY_SPIRIT: 2, ABILITY_PERISH_BODY: -1, ABILITY_WANDERING_SPIRIT: 2, ABILITY_GORILLA_TACTICS: 4,
};

export const sEncouragedEncoreEffects: readonly string[] = [
  "EFFECT_DREAM_EATER", "EFFECT_ATTACK_UP", "EFFECT_DEFENSE_UP", "EFFECT_SPEED_UP", "EFFECT_SPECIAL_ATTACK_UP",
  "EFFECT_HAZE", "EFFECT_ROAR", "EFFECT_CONVERSION", "EFFECT_TOXIC", "EFFECT_LIGHT_SCREEN", "EFFECT_REST",
  "EFFECT_SUPER_FANG", "EFFECT_SPECIAL_DEFENSE_UP_2", "EFFECT_CONFUSE", "EFFECT_POISON", "EFFECT_PARALYZE",
  "EFFECT_LEECH_SEED", "EFFECT_DO_NOTHING", "EFFECT_ATTACK_UP_2", "EFFECT_ENCORE", "EFFECT_CONVERSION_2",
  "EFFECT_LOCK_ON", "EFFECT_HEAL_BELL", "EFFECT_MEAN_LOOK", "EFFECT_NIGHTMARE", "EFFECT_PROTECT", "EFFECT_SKILL_SWAP",
  "EFFECT_FORESIGHT", "EFFECT_PERISH_SONG", "EFFECT_SANDSTORM", "EFFECT_ENDURE", "EFFECT_SWAGGER", "EFFECT_ATTRACT",
  "EFFECT_SAFEGUARD", "EFFECT_RAIN_DANCE", "EFFECT_SUNNY_DAY", "EFFECT_BELLY_DRUM", "EFFECT_PSYCH_UP",
  "EFFECT_FUTURE_SIGHT", "EFFECT_FAKE_OUT", "EFFECT_STOCKPILE", "EFFECT_SPIT_UP", "EFFECT_SWALLOW", "EFFECT_HAIL",
  "EFFECT_TORMENT", "EFFECT_WILL_O_WISP", "EFFECT_FOLLOW_ME", "EFFECT_CHARGE", "EFFECT_TRICK", "EFFECT_ROLE_PLAY",
  "EFFECT_INGRAIN", "EFFECT_RECYCLE", "EFFECT_KNOCK_OFF", "EFFECT_SKILL_SWAP", "EFFECT_IMPRISON", "EFFECT_REFRESH",
  "EFFECT_GRUDGE", "EFFECT_TEETER_DANCE", "EFFECT_MUD_SPORT", "EFFECT_WATER_SPORT", "EFFECT_DRAGON_DANCE",
  "EFFECT_CAMOUFLAGE",
];

/** Effects GetMoveDamageResult never calls the strongest move (the C list ends with a 0xFFFF sentinel). */
export const sDiscouragedPowerfulMoveEffects: readonly string[] = [
  "EFFECT_EXPLOSION", "EFFECT_DREAM_EATER", "EFFECT_RECHARGE", "EFFECT_SKULL_BASH", "EFFECT_SPIT_UP",
  "EFFECT_FOCUS_PUNCH", "EFFECT_SUPERPOWER", "EFFECT_ERUPTION", "EFFECT_MIND_BLOWN",
];

// The Z-move entries of this list are behind #ifdefs that are not defined in Inclement.
export const sIgnoreMoldBreakerMoves: readonly string[] = [
  "MOVE_MOONGEIST_BEAM", "MOVE_SUNSTEEL_STRIKE", "MOVE_PHOTON_GEYSER",
];

export const sInstructBannedMoves: readonly string[] = [
  "MOVE_INSTRUCT", "MOVE_BIDE", "MOVE_FOCUS_PUNCH", "MOVE_BEAK_BLAST", "MOVE_SHELL_TRAP", "MOVE_SKETCH",
  "MOVE_TRANSFORM", "MOVE_MIMIC", "MOVE_KINGS_SHIELD", "MOVE_STRUGGLE", "MOVE_BOUNCE", "MOVE_DIG", "MOVE_DIVE",
  "MOVE_FLY", "MOVE_FREEZE_SHOCK", "MOVE_GEOMANCY", "MOVE_ICE_BURN", "MOVE_PHANTOM_FORCE", "MOVE_RAZOR_WIND",
  "MOVE_SHADOW_FORCE", "MOVE_SKULL_BASH", "MOVE_SKY_ATTACK", "MOVE_SKY_DROP", "MOVE_SOLAR_BEAM", "MOVE_SOLAR_BLADE",
];

export const sRechargeMoves: readonly string[] = [
  "MOVE_HYPER_BEAM", "MOVE_BLAST_BURN", "MOVE_HYDRO_CANNON", "MOVE_FRENZY_PLANT", "MOVE_GIGA_IMPACT",
  "MOVE_ROCK_WRECKER", "MOVE_ROAR_OF_TIME", "MOVE_PRISMATIC_LASER", "MOVE_METEOR_ASSAULT", "MOVE_ETERNABEAM",
];

export const sOtherMoveCallingMoves: readonly string[] = [
  "MOVE_ASSIST", "MOVE_COPYCAT", "MOVE_ME_FIRST", "MOVE_METRONOME", "MOVE_MIRROR_MOVE", "MOVE_NATURE_POWER",
  "MOVE_SLEEP_TALK",
];

// ---------- random, history ----------

/** Random() % 255 < val (note: 255, not 256). */
export function AI_RandLessThan(val: number): boolean {
  return G.rng.below(255, toU8(val));
}

export function RecordLastUsedMoveByTarget(): void {
  RecordKnownMove(G.battlerTarget, G.lastMoves[G.battlerTarget]);
}

export function IsBattlerAIControlled(battlerId: number): boolean {
  switch (GetBattlerPosition(battlerId)) {
    case 0: // B_POSITION_PLAYER_LEFT
    default:
      return false;
    case 1: // B_POSITION_OPPONENT_LEFT
      return true;
    case 2: // B_POSITION_PLAYER_RIGHT
      return (G.battleTypeFlags & C.BATTLE_TYPE_INGAME_PARTNER) !== 0;
    case 3: // B_POSITION_OPPONENT_RIGHT
      return true;
  }
}

export function ClearBattlerMoveHistory(battlerId: number): void {
  G.history.usedMoves[battlerId].fill("MOVE_NONE");
  G.history.moveHistory[battlerId].fill("MOVE_NONE");
  G.history.moveHistoryIndex[battlerId] = 0;
}

export function RecordLastUsedMoveBy(battlerId: number, move: string): void {
  let index = toU8(G.history.moveHistoryIndex[battlerId] + 1);
  if (index >= C.AI_MOVE_HISTORY_COUNT) index = 0;
  G.history.moveHistoryIndex[battlerId] = index;
  G.history.moveHistory[battlerId][index] = move;
}

export function RecordKnownMove(battlerId: number, move: string): void {
  const used = G.history.usedMoves[battlerId];
  for (let i = 0; i < MAX_MON_MOVES; i++) {
    if (used[i] === move) break;
    if (used[i] === "MOVE_NONE") {
      used[i] = move;
      break;
    }
  }
}

export function RecordAbilityBattle(battlerId: number, abilityId: string): void {
  G.history.abilities[battlerId] = abilityId;
}

export function ClearBattlerAbilityHistory(battlerId: number): void {
  G.history.abilities[battlerId] = "ABILITY_NONE";
}

export function RecordItemEffectBattle(battlerId: number, itemEffect: string): void {
  G.history.itemEffects[battlerId] = itemEffect;
}

export function ClearBattlerItemEffectHistory(battlerId: number): void {
  G.history.itemEffects[battlerId] = "HOLD_EFFECT_NONE";
}

// ---------- swapping in the AI's view of a player battler ----------

export function SaveBattlerData(battlerId: number): void {
  if (!IsBattlerAIControlled(battlerId)) {
    const mon = G.battleMons[battlerId];
    const s = sSaved[battlerId];
    s.ability = mon.ability;
    s.heldItem = mon.item;
    s.species = mon.species;
    for (let i = 0; i < 4; i++) s.moves[i] = mon.moves[i];
  }
}

/** Replaces a player battler's ability/item/moves/species with what the AI knows of them (undo with RestoreBattlerData). */
export function SetBattlerData(battlerId: number): void {
  if (!IsBattlerAIControlled(battlerId)) {
    const mon = G.battleMons[battlerId];
    const base = gBaseStats(mon.species);

    if (G.history.abilities[battlerId] !== "ABILITY_NONE") mon.ability = G.history.abilities[battlerId];
    // Quirk: only slots 0 and 1 are compared, so a species whose only alternative is the hidden ability (slot 2)
    // is treated as having just its first ability.
    else if (base.abilities[1] === "ABILITY_NONE" || base.abilities[1] === base.abilities[0]) mon.ability = base.abilities[0];
    else mon.ability = "ABILITY_NONE";

    if (G.history.itemEffects[battlerId] === "HOLD_EFFECT_NONE") mon.item = "ITEM_NONE";

    // Moves are changed in place: callers may hold a reference to this array (as the C holds a pointer).
    for (let i = 0; i < 4; i++) {
      if (G.history.usedMoves[battlerId][i] === "MOVE_NONE") mon.moves[i] = "MOVE_NONE";
    }

    const illusionMon = GetIllusionMonPtr(battlerId);
    if (illusionMon != null) mon.species = illusionMon.species;
  }
}

export function RestoreBattlerData(battlerId: number): void {
  if (!IsBattlerAIControlled(battlerId)) {
    const mon = G.battleMons[battlerId];
    const s = sSaved[battlerId];
    mon.ability = s.ability;
    mon.item = s.heldItem;
    mon.species = s.species;
    for (let i = 0; i < 4; i++) mon.moves[i] = s.moves[i];
  }
}

// ---------- simple battler checks ----------

export function GetHealthPercentage(battlerId: number): number {
  return Math.floor((100 * G.battleMons[battlerId].hp) / G.battleMons[battlerId].maxHP);
}

export function AtMaxHp(battlerId: number): boolean {
  return GetHealthPercentage(battlerId) === 100;
}

export function IsBattlerTrapped(battler: number, checkSwitch: boolean): boolean {
  const holdEffect = AI_GetHoldEffect(battler);
  if (IS_BATTLER_OF_TYPE(battler, "Ghost")
    || (checkSwitch && holdEffect === "HOLD_EFFECT_SHED_SHELL")
    || (!checkSwitch && GetBattlerAbility(battler) === "ABILITY_RUN_AWAY")
    || (!checkSwitch && holdEffect === "HOLD_EFFECT_CAN_ALWAYS_RUN")) {
    return false;
  } else {
    if (G.battleMons[battler].status2 & (C.STATUS2_ESCAPE_PREVENTION | C.STATUS2_WRAPPED)
      || IsAbilityPreventingEscape(battler)
      || G.statuses3[battler] & C.STATUS3_ROOTED
      || (G.fieldStatuses & C.STATUS_FIELD_FAIRY_LOCK))
      return true;
  }
  return false;
}

export function GetTotalBaseStat(species: string): number {
  const b = gBaseStats(species);
  return b.baseHP + b.baseAttack + b.baseDefense + b.baseSpeed + b.baseSpAttack + b.baseSpDefense;
}

export function IsTruantMonVulnerable(battlerAI: number, opposingBattler: number): boolean {
  const moves = GetMovesArray(opposingBattler);
  for (let i = 0; i < MAX_MON_MOVES; i++) {
    if (gBattleMoves(moves[i]).effect === "EFFECT_PROTECT" && moves[i] !== "MOVE_ENDURE") return true;
    if (gBattleMoves(moves[i]).effect === "EFFECT_SEMI_INVULNERABLE" && GetWhoStrikesFirst(battlerAI, opposingBattler, true) === 1)
      return true;
  }
  return false;
}

// ---------- move checks ----------

// Quirk: the holdEffect argument is ignored; the battler's real item is read instead (even a player's unrevealed one).
export function IsAffectedByPowder(battler: number, ability: string, _holdEffect: string): boolean {
  if ((C.B_POWDER_GRASS >= C.GEN_6 && IS_BATTLER_OF_TYPE(battler, "Grass"))
    || ability === "ABILITY_OVERCOAT"
    || GetBattlerHoldEffect(battler, true) === "HOLD_EFFECT_SAFETY_GOGGLES")
    return false;
  return true;
}

/** True when none of the battler's usable moves of this split can affect the target. */
export function MovesWithSplitUnusable(attacker: number, target: number, split: string): boolean {
  let usable = 0;
  const unusable = CheckMoveLimitations(attacker, 0, 0xff);
  const moves = GetMovesArray(attacker);

  for (let i = 0; i < MAX_MON_MOVES; i++) {
    if (isRealMove(moves[i]) && GetBattleMoveSplit(moves[i]) === split && !(unusable & gBitTable(i))) {
      SetTypeBeforeUsingMove(moves[i], attacker);
      const moveType = GET_MOVE_TYPE(moves[i]);
      if (CalcTypeEffectivenessMultiplier(moves[i], moveType, attacker, target, false) !== 0) usable |= gBitTable(i);
    }
  }
  return usable === 0;
}

// Static and never called in the game; kept for completeness (exported only so it isn't an unused local).
export function AI_GetIfCrit(move: string, battlerAtk: number, battlerDef: number): boolean {
  let isCrit: boolean;
  switch (CalcCritChanceStage(battlerAtk, battlerDef, move, false)) {
    case -1:
    case 0:
    default:
      isCrit = false;
      break;
    case 1:
      isCrit = moveHasFlag(move, "FLAG_HIGH_CRIT") && G.rng.below(5, 1);
      break;
    case 2:
      if (moveHasFlag(move, "FLAG_HIGH_CRIT") && G.rng.below(2, 1)) isCrit = true;
      else if (!moveHasFlag(move, "FLAG_HIGH_CRIT") && G.rng.below(4, 1)) isCrit = true;
      else isCrit = false;
      break;
    case -2:
    case 3:
    case 4:
      isCrit = true;
      break;
  }
  return isCrit;
}

/**
 * The AI's damage estimate: crit-weighted average of the non-random damage, computed on the AI's view of both
 * battlers (SetBattlerData), plus fixed-damage and multi-hit adjustments.
 */
export function AI_CalcDamage(move: string, battlerAtk: number, battlerDef: number): number {
  let dmg: number;

  SaveBattlerData(battlerAtk);
  SaveBattlerData(battlerDef);
  SetBattlerData(battlerAtk);
  SetBattlerData(battlerDef);

  G.battleStruct.dynamicMoveType = "";
  SetTypeBeforeUsingMove(move, battlerAtk);
  const moveType = GET_MOVE_TYPE(move);

  const critChance = GetInverseCritChance(battlerAtk, battlerDef, move);
  const normalDmg = CalculateMoveDamage(move, battlerAtk, battlerDef, moveType, 0, false, false, false);
  const critDmg = CalculateMoveDamage(move, battlerAtk, battlerDef, moveType, 0, true, false, false);

  if (critChance === -1) dmg = normalDmg;
  else dmg = idiv(critDmg + normalDmg * (critChance - 1), critChance);

  // Quirk: AI_DATA->atkAbility is the AI's own battler's ability even when this is called with the player as the
  // attacker (CanTargetFaintAi...), so Parental Bond / Skill Link below follow the AI mon's ability.
  const atkAbility = G.ai.data.atkAbility;
  switch (gBattleMoves(move).effect) {
    case "EFFECT_LEVEL_DAMAGE":
    case "EFFECT_PSYWAVE":
      dmg = G.battleMons[battlerAtk].level * (atkAbility === "ABILITY_PARENTAL_BOND" ? 2 : 1);
      break;
    case "EFFECT_DRAGON_RAGE":
      dmg = 40 * (atkAbility === "ABILITY_PARENTAL_BOND" ? 2 : 1);
      break;
    case "EFFECT_SONICBOOM":
      dmg = 20 * (atkAbility === "ABILITY_PARENTAL_BOND" ? 2 : 1);
      break;
    case "EFFECT_MULTI_HIT":
      dmg *= atkAbility === "ABILITY_SKILL_LINK" ? 5 : 3;
      break;
    case "EFFECT_TRIPLE_KICK":
      dmg *= atkAbility === "ABILITY_SKILL_LINK" ? 6 : 5;
      break;
    case "EFFECT_ENDEAVOR":
      dmg = Math.max(0, G.battleMons[battlerDef].hp - G.battleMons[battlerAtk].hp);
      break;
    case "EFFECT_SUPER_FANG":
      dmg = atkAbility === "ABILITY_PARENTAL_BOND"
        ? Math.max(2, idiv(G.battleMons[battlerDef].hp * 3, 4))
        : Math.max(1, idiv(G.battleMons[battlerDef].hp, 2));
      break;
    case "EFFECT_FINAL_GAMBIT":
      dmg = G.battleMons[battlerAtk].hp;
      break;
  }

  if (moveHasFlag(move, "FLAG_TWO_STRIKES")) dmg *= 2;
  else if (move === "MOVE_SURGING_STRIKES"
    || (move === "MOVE_WATER_SHURIKEN" && G.battleMons[battlerAtk].species === "SPECIES_GRENINJA_ASH"))
    dmg *= 3;

  RestoreBattlerData(battlerAtk);
  RestoreBattlerData(battlerDef);

  return dmg | 0;
}

const isRecoilEffect = (e: string) =>
  e === "EFFECT_RECOIL_25" || e === "EFFECT_RECOIL_IF_MISS" || e === "EFFECT_RECOIL_50" || e === "EFFECT_RECOIL_33"
  || e === "EFFECT_RECOIL_33_STATUS";

/** Tie-break between two equally strong moves: 0 = move1 better, 1 = move2 better, 2 = no preference. */
function WhichMoveBetter(move1: string, move2: string): number {
  const defAbility = AI_GetAbility(G.battlerTarget);
  const e1 = gBattleMoves(move1).effect;
  const e2 = gBattleMoves(move2).effect;

  // Contact punishment makes physical moves worse.
  if (AI_GetHoldEffect(G.battlerAI) !== "HOLD_EFFECT_PROTECTIVE_PADS"
    && (G.history.itemEffects[G.battlerTarget] === "HOLD_EFFECT_ROCKY_HELMET"
      || defAbility === "ABILITY_IRON_BARBS" || defAbility === "ABILITY_ROUGH_SKIN")) {
    if (IS_MOVE_PHYSICAL(move1) && !IS_MOVE_PHYSICAL(move2)) return 1;
    if (IS_MOVE_PHYSICAL(move2) && !IS_MOVE_PHYSICAL(move1)) return 0;
  }
  // Recoil.
  if (GetBattlerAbility(G.battlerAI) !== "ABILITY_ROCK_HEAD") {
    if (isRecoilEffect(e1) && !isRecoilEffect(e2) && e2 !== "EFFECT_RECHARGE") return 1;
    if (isRecoilEffect(e2) && !isRecoilEffect(e1) && e1 !== "EFFECT_RECHARGE") return 0;
  }
  // Recharge.
  if (e1 === "EFFECT_RECHARGE" && e2 !== "EFFECT_RECHARGE") return 1;
  if (e2 === "EFFECT_RECHARGE" && e1 !== "EFFECT_RECHARGE") return 0;
  // A move with an additional effect beats a plain hit (EFFECT_HIT is effect 0).
  if (e1 === "EFFECT_HIT" && e2 !== "EFFECT_HIT") return 1;
  if (e2 === "EFFECT_HIT" && e1 !== "EFFECT_HIT") return 0;

  return 2;
}

/** MOVE_POWER_BEST / GOOD / WEAK for `move` (the one at AI_THINKING_STRUCT->movesetIndex) against the target. */
export function GetMoveDamageResult(move: string): number {
  const aiMoves = G.battleMons[G.battlerAI].moves;
  const moveDmgs: number[] = [0, 0, 0, 0];
  let funcResult: number;

  if (gBattleMoves(move).power !== 0 && !sDiscouragedPowerfulMoveEffects.includes(gBattleMoves(move).effect)) {
    for (let checkedMove = 0; checkedMove < MAX_MON_MOVES; checkedMove++) {
      const m = aiMoves[checkedMove];
      if (m !== "MOVE_NONE" && !sDiscouragedPowerfulMoveEffects.includes(gBattleMoves(m).effect) && gBattleMoves(m).power !== 0)
        moveDmgs[checkedMove] = G.ai.simulatedDmg[G.battlerAI][G.battlerTarget][checkedMove];
      else moveDmgs[checkedMove] = 0;
    }

    // 5% margin for the damage roll.
    const hp = G.battleMons[G.battlerTarget].hp + idiv(5 * G.battleMons[G.battlerTarget].hp, 100);
    // Any KO is as good as any other.
    for (let i = 0; i < MAX_MON_MOVES; i++) {
      if (moveDmgs[i] > hp) moveDmgs[i] = hp;
    }

    let bestId = 0;
    for (let i = 1; i < MAX_MON_MOVES; i++) {
      if (moveDmgs[i] > moveDmgs[bestId]) bestId = i;
      // Quirk: this is not an else, so right after a new best is found it is compared with itself; that reaches
      // the coin flip (no change to bestId, but the random call still happens).
      if (moveDmgs[i] === moveDmgs[bestId]) {
        switch (WhichMoveBetter(aiMoves[bestId], aiMoves[i])) {
          case 2:
            if (G.rng.below(2, 1)) break; // Random() & 1
            bestId = i; // falls through to case 1 in the C
            break;
          case 1:
            bestId = i;
            break;
        }
      }
    }

    const currId = G.ai.movesetIndex;
    if (currId === bestId) funcResult = C.MOVE_POWER_BEST;
    else if ((moveDmgs[currId] >= hp || moveDmgs[bestId] < hp)
      && idiv(moveDmgs[bestId] * 100, hp) - idiv(moveDmgs[currId] * 100, hp) <= 30
      && WhichMoveBetter(aiMoves[bestId], aiMoves[currId]) !== 0)
      funcResult = C.MOVE_POWER_GOOD;
    else funcResult = C.MOVE_POWER_WEAK;
  } else {
    funcResult = C.MOVE_POWER_WEAK;
  }

  // The C also stores this in AI_THINKING_STRUCT->funcResult; nothing else in the AI reads it.
  return toU8(funcResult);
}

export function GetCurrDamageHpPercent(battlerAtk: number, battlerDef: number): number {
  const bestDmg = G.ai.simulatedDmg[battlerAtk][battlerDef][G.ai.movesetIndex];
  return idiv(bestDmg * 100, G.battleMons[battlerDef].maxHP) >>> 0;
}

/** Type effectiveness in UQ4.12 (4096 = neutral) on the AI's view of both battlers. */
export function AI_GetTypeEffectiveness(move: string, battlerAtk: number, battlerDef: number): number {
  SaveBattlerData(battlerAtk);
  SaveBattlerData(battlerDef);
  SetBattlerData(battlerAtk);
  SetBattlerData(battlerDef);

  G.battleStruct.dynamicMoveType = "";
  SetTypeBeforeUsingMove(move, battlerAtk);
  const moveType = GET_MOVE_TYPE(move);
  const typeEffectiveness = toU16(CalcTypeEffectivenessMultiplier(move, moveType, battlerAtk, battlerDef, false));

  RestoreBattlerData(battlerAtk);
  RestoreBattlerData(battlerDef);

  return typeEffectiveness;
}

export function AI_GetMoveEffectiveness(move: string, battlerAtk: number, battlerDef: number): number {
  let damageVar: number;

  G.moveResultFlags = 0;
  G.currentMove = move;
  const effectivenessMultiplier = AI_GetTypeEffectiveness(G.currentMove, battlerAtk, battlerDef);

  // Status moves always count as neutral.
  if (gBattleMoves(move).split === "SPLIT_STATUS") return C.AI_EFFECTIVENESS_x1;

  switch (effectivenessMultiplier) {
    case UQ_4_12(0.0):
    default:
      damageVar = C.AI_EFFECTIVENESS_x0;
      break;
    case UQ_4_12(0.25):
      damageVar = C.AI_EFFECTIVENESS_x0_25;
      break;
    case UQ_4_12(0.5):
      damageVar = C.AI_EFFECTIVENESS_x0_5;
      break;
    case UQ_4_12(1.0):
      damageVar = C.AI_EFFECTIVENESS_x1;
      break;
    case UQ_4_12(2.0):
      damageVar = C.AI_EFFECTIVENESS_x2;
      break;
    case UQ_4_12(4.0):
      damageVar = C.AI_EFFECTIVENESS_x4;
      break;
  }
  return toU8(damageVar);
}

/**
 * AI_CHECK_FASTER (0): does the AI's battler act first; AI_CHECK_SLOWER (1): does the target act first.
 * First compares the considered move's priority against each move the AI knows of the target; on a tie, by speed.
 */
export function IsAiFaster(battler: number): boolean {
  let fasterAI = 0, fasterPlayer = 0;

  const prioAI = GetMovePriority(G.battlerAI, G.ai.moveConsidered);
  SaveBattlerData(G.battlerTarget);
  SetBattlerData(G.battlerTarget);
  for (let i = 0; i < MAX_MON_MOVES; i++) {
    const m = G.battleMons[G.battlerTarget].moves[i];
    if (!isRealMove(m)) continue;
    const prioPlayer = GetMovePriority(G.battlerTarget, m);
    if (prioAI > prioPlayer) fasterAI++;
    else if (prioPlayer > prioAI) fasterPlayer++;
  }
  RestoreBattlerData(G.battlerTarget);

  if (fasterAI > fasterPlayer) return battler === 0;
  else if (fasterAI < fasterPlayer) return battler === 1;
  // Same priority (as far as the AI knows): decided by speed.
  return GetWhoStrikesFirst(G.battlerAI, G.battlerTarget, true) === battler;
}

/** Can battlerDef KO battlerAtk with one of its (known) usable moves. */
export function CanTargetFaintAi(battlerDef: number, battlerAtk: number): boolean {
  const unusable = CheckMoveLimitations(battlerDef, 0, 0xff);
  const moves = GetMovesArray(battlerDef);

  for (let i = 0; i < MAX_MON_MOVES; i++) {
    if (isRealMove(moves[i]) && !(unusable & gBitTable(i))
      && AI_CalcDamage(moves[i], battlerDef, battlerAtk) >= G.battleMons[battlerAtk].hp)
      return true;
  }
  return false;
}

/** Can the AI KO the target with one usable move (in numHits hits when numHits > 0), from simulatedDmg. */
export function CanAIFaintTarget(battlerAtk: number, battlerDef: number, numHits: number): boolean {
  const moveLimitations = CheckMoveLimitations(battlerAtk, 0, 0xff);
  const moves = G.battleMons[battlerAtk].moves;

  for (let i = 0; i < MAX_MON_MOVES; i++) {
    if (isRealMove(moves[i]) && !(moveLimitations & gBitTable(i))) {
      let dmg = G.ai.simulatedDmg[battlerAtk][battlerDef][i];
      if (numHits) dmg *= numHits;
      if (G.battleMons[battlerDef].hp <= dmg) return true;
    }
  }
  return false;
}

export function CanMoveFaintBattler(move: string, battlerDef: number, battlerAtk: number, _nHits: number): boolean {
  CheckMoveLimitations(battlerDef, 0, 0xff);
  // Quirk: the C tests `unusable & gBitTable[i]` with `i` never set (undefined behaviour), and ignores nHits.
  // TODO(port): the uninitialised index can't be reproduced; the limitation test is skipped (move treated as usable).
  if (isRealMove(move) && AI_CalcDamage(move, battlerDef, battlerAtk) >= G.battleMons[battlerAtk].hp) return true;
  return false;
}

/** CanTargetFaintAi with the AI's HP shifted by hpMod and the damage multiplied by dmgMod (when non-zero). */
export function CanTargetFaintAiWithMod(battlerDef: number, battlerAtk: number, hpMod: number, dmgMod: number): boolean {
  const unusable = CheckMoveLimitations(battlerDef, 0, 0xff);
  // Unlike CanTargetFaintAi this reads the moves the AI has seen directly, even with AI_FLAG_CHECK_FOE.
  const moves = G.history.usedMoves[battlerDef];

  for (let i = 0; i < MAX_MON_MOVES; i++) {
    // Damage is computed before the move is checked (also for MOVE_NONE). u32 arithmetic: a negative HP
    // or a negative modifier wraps around.
    let dmg = AI_CalcDamage(moves[i], battlerDef, battlerAtk) >>> 0;
    const hpCheck = (G.battleMons[battlerAtk].hp + hpMod) >>> 0;
    if (dmgMod) dmg = Math.imul(dmg, dmgMod) >>> 0;

    if (isRealMove(moves[i]) && !(unusable & gBitTable(i)) && dmg >= hpCheck) return true;
  }
  return false;
}

// ---------- what the AI knows of abilities and items ----------

export function AI_IsAbilityOnSide(battlerId: number, ability: string): boolean {
  if (IsBattlerAlive(battlerId) && AI_GetAbility(battlerId) === ability) return true;
  else if (IsBattlerAlive(BATTLE_PARTNER(battlerId)) && AI_GetAbility(BATTLE_PARTNER(battlerId)) === ability) return true;
  return false;
}

/**
 * The ability the AI believes a battler has (no suppression checks). Its own battlers, and every battler with
 * AI_FLAG_CHECK_FOE, are known exactly; otherwise a revealed ability, then trapping abilities, else a random guess
 * among the species' abilities. Every call guesses again.
 */
export function AI_GetAbility(battlerId: number): string {
  const knownAbility = GetBattlerAbility(battlerId);

  if (IsBattlerAIControlled(battlerId) || (G.ai.aiFlags & C.AI_FLAG_CHECK_FOE)) return knownAbility;

  // Suppressed (Neutralizing Gas, Gastro Acid).
  if (knownAbility === "ABILITY_NONE") return knownAbility;

  if (G.history.abilities[battlerId] !== "ABILITY_NONE") return G.history.abilities[battlerId];

  // Trapping abilities are always treated as known.
  if (knownAbility === "ABILITY_SHADOW_TAG" || knownAbility === "ABILITY_MAGNET_PULL" || knownAbility === "ABILITY_ARENA_TRAP")
    return knownAbility;

  const abilities = gBaseStats(G.battleMons[battlerId].species).abilities;
  if (abilities[0] !== "ABILITY_NONE") {
    // The game rerolls Random() % NUM_ABILITY_SLOTS until it lands on a non-empty slot. That loop is one choice
    // here with the same outcome odds (each non-empty slot weighted by P(Random() % 3 == slot), renormalised),
    // so the odds enumeration doesn't recurse forever on empty slots.
    const n = C.NUM_ABILITY_SLOTS;
    const w = Array.from({ length: n }, (_, k) => (abilities[k] !== "ABILITY_NONE" ? Math.floor(65536 / n) + (k < 65536 % n ? 1 : 0) : 0));
    const total = w.reduce((a, b) => a + b, 0);
    return abilities[G.rng.choose(w.map((x) => x / total))];
  }

  return "ABILITY_NONE"; // Unknown.
}

/** The hold effect the AI believes a battler has: the player's only once revealed (BATTLE_HISTORY). */
export function AI_GetHoldEffect(battlerId: number): string {
  let holdEffect: string;

  if (!IsBattlerAIControlled(battlerId)) holdEffect = G.history.itemEffects[battlerId];
  else holdEffect = GetBattlerHoldEffect(battlerId, false);

  if (G.ai.aiFlags & C.AI_FLAG_NEGATE_UNAWARE) return holdEffect;

  if (G.statuses3[battlerId] & C.STATUS3_EMBARGO) return "HOLD_EFFECT_NONE";
  if (G.fieldStatuses & C.STATUS_FIELD_MAGIC_ROOM) return "HOLD_EFFECT_NONE";
  // Note: may guess the ability at random (AI_GetAbility).
  if (AI_GetAbility(battlerId) === "ABILITY_KLUTZ" && !(G.statuses3[battlerId] & C.STATUS3_GASTRO_ACID)) return "HOLD_EFFECT_NONE";

  return holdEffect;
}

export function AI_IsTerrainAffected(battlerId: number, flags: number): boolean {
  if (G.statuses3[battlerId] & C.STATUS3_SEMI_INVULNERABLE) return false;
  else if (!(G.fieldStatuses & flags)) return false;
  return AI_IsBattlerGrounded(battlerId);
}

/** IsBattlerGrounded with the AI's knowledge of the item and ability. */
export function AI_IsBattlerGrounded(battlerId: number): boolean {
  const holdEffect = AI_GetHoldEffect(battlerId);

  if (holdEffect === "HOLD_EFFECT_IRON_BALL") return true;
  else if (G.fieldStatuses & C.STATUS_FIELD_GRAVITY) return true;
  else if (G.statuses3[battlerId] & C.STATUS3_ROOTED) return true;
  else if (G.statuses3[battlerId] & C.STATUS3_SMACKED_DOWN) return true;
  else if (G.statuses3[battlerId] & C.STATUS3_TELEKINESIS) return false;
  else if (G.statuses3[battlerId] & C.STATUS3_MAGNET_RISE) return false;
  else if (holdEffect === "HOLD_EFFECT_AIR_BALLOON") return false;
  else if (AI_GetAbility(battlerId) === "ABILITY_LEVITATE") return false;
  else if (IS_BATTLER_OF_TYPE(battlerId, "Flying")) return false;
  return true;
}

export function DoesBattlerIgnoreAbilityChecks(atkAbility: string, move: string): boolean {
  // AI_FLAG_NEGATE_UNAWARE: this AI doesn't understand Mold Breaker and co.
  if (G.ai.aiFlags & C.AI_FLAG_NEGATE_UNAWARE) return false;

  for (let i = 0; i < sIgnoreMoldBreakerMoves.length; i++) {
    if (move === sIgnoreMoldBreakerMoves[i]) return true;
  }
  if (atkAbility === "ABILITY_MOLD_BREAKER" || atkAbility === "ABILITY_TERAVOLT" || atkAbility === "ABILITY_TURBOBLAZE")
    return true;
  return false;
}

export function AI_WeatherHasEffect(): boolean {
  // AI_FLAG_NEGATE_UNAWARE: this AI doesn't understand weather suppression.
  if (G.ai.aiFlags & C.AI_FLAG_NEGATE_UNAWARE) return true;

  for (let i = 0; i < G.battlersCount; i++) {
    // Quirk: AI_GetAbility is called twice, so an unknown ability is guessed twice (two separate random choices).
    if (IsBattlerAlive(i) && (AI_GetAbility(i) === "ABILITY_AIR_LOCK" || AI_GetAbility(i) === "ABILITY_CLOUD_NINE"))
      return false;
  }
  return true;
}

// ---------- move effect groups ----------

export function IsAromaVeilProtectedMove(move: string): boolean {
  switch (move) {
    case "MOVE_DISABLE":
    case "MOVE_ATTRACT":
    case "MOVE_ENCORE":
    case "MOVE_TORMENT":
    case "MOVE_TAUNT":
    case "MOVE_HEAL_BLOCK":
      return true;
    default:
      return false;
  }
}

export function IsNonVolatileStatusMoveEffect(moveEffect: string): boolean {
  switch (moveEffect) {
    case "EFFECT_SLEEP":
    case "EFFECT_TOXIC":
    case "EFFECT_POISON":
    case "EFFECT_PARALYZE":
    case "EFFECT_WILL_O_WISP":
    case "EFFECT_YAWN":
      return true;
    default:
      return false;
  }
}

// EFFECT_CONFUSE_HIT is left out on purpose (only used for Electric Terrain, where Signal Beam etc. are fine).
export function IsConfusionMoveEffect(moveEffect: string): boolean {
  switch (moveEffect) {
    case "EFFECT_SWAGGER":
    case "EFFECT_FLATTER":
    case "EFFECT_TEETER_DANCE":
      return true;
    default:
      return false;
  }
}

export function IsStatLoweringMoveEffect(moveEffect: string): boolean {
  switch (moveEffect) {
    case "EFFECT_ATTACK_DOWN":
    case "EFFECT_DEFENSE_DOWN":
    case "EFFECT_SPEED_DOWN":
    case "EFFECT_SPECIAL_ATTACK_DOWN":
    case "EFFECT_SPECIAL_DEFENSE_DOWN":
    case "EFFECT_ACCURACY_DOWN":
    case "EFFECT_EVASION_DOWN":
    case "EFFECT_ATTACK_DOWN_2":
    case "EFFECT_DEFENSE_DOWN_2":
    case "EFFECT_SPEED_DOWN_2":
    case "EFFECT_SPECIAL_ATTACK_DOWN_2":
    case "EFFECT_SPECIAL_DEFENSE_DOWN_2":
    case "EFFECT_ACCURACY_DOWN_2":
    case "EFFECT_EVASION_DOWN_2":
      return true;
    default:
      return false;
  }
}

export function IsHazardMoveEffect(moveEffect: string): boolean {
  switch (moveEffect) {
    case "EFFECT_SPIKES":
    case "EFFECT_TOXIC_SPIKES":
    case "EFFECT_STICKY_WEB":
    case "EFFECT_STEALTH_ROCK":
      return true;
    default:
      return false;
  }
}

export function IsMoveRedirectionPrevented(move: string, atkAbility: string): boolean {
  if (G.ai.aiFlags & C.AI_FLAG_NEGATE_UNAWARE) return false;

  if (move === "MOVE_SKY_DROP" || move === "MOVE_SNIPE_SHOT"
    || atkAbility === "ABILITY_PROPELLER_TAIL" || atkAbility === "ABILITY_STALWART")
    return true;
  return false;
}

// ---------- accuracy ----------

/** Like the game's accuracy calc, but with the abilities/hold effects the AI believes in (passed in). */
export function AI_GetMoveAccuracy(battlerAtk: number, battlerDef: number, atkAbility: string, defAbility: string,
  atkHoldEffect: string, defHoldEffect: string, move: string): number {
  // Quirk: atkParam and defParam are never set in the C (uninitialised locals), so Bright Powder/Lax Incense and
  // Wide/Zoom Lens use whatever was in the register.
  // TODO(port): the garbage value can't be known; 0 is used (those items then change nothing).
  const atkParam = 0, defParam = 0;

  // Not modelled: gPotentialItemEffectBattler = battlerDef (only picks the battler for item messages).
  let accStage = G.battleMons[battlerAtk].statStages[STAT_ACC];
  let evasionStage = G.battleMons[battlerDef].statStages[STAT_EVASION];
  if (atkAbility === "ABILITY_UNAWARE") evasionStage = DEFAULT_STAT_STAGE;
  if (moveHasFlag(move, "FLAG_STAT_STAGES_IGNORED")) evasionStage = DEFAULT_STAT_STAGE;
  if (defAbility === "ABILITY_UNAWARE") accStage = DEFAULT_STAT_STAGE;

  let buff: number;
  if (G.battleMons[battlerDef].status2 & C.STATUS2_FORESIGHT || G.statuses3[battlerDef] & C.STATUS3_MIRACLE_EYED)
    buff = accStage;
  else buff = accStage + DEFAULT_STAT_STAGE - evasionStage;

  if (buff < MIN_STAT_STAGE) buff = MIN_STAT_STAGE;
  if (buff > MAX_STAT_STAGE) buff = MAX_STAT_STAGE;

  let moveAcc = gBattleMoves(move).accuracy;
  // Thunder and Hurricane in sun.
  if (WEATHER_HAS_EFFECT() && G.battleWeather & C.WEATHER_SUN_ANY
    && (gBattleMoves(move).effect === "EFFECT_THUNDER" || gBattleMoves(move).effect === "EFFECT_HURRICANE"))
    moveAcc = 50;
  if (defAbility === "ABILITY_WONDER_SKIN" && gBattleMoves(move).power === 0) moveAcc = 50;

  let calc = gAccuracyStageRatios[buff].dividend * moveAcc;
  calc = Math.floor(calc / gAccuracyStageRatios[buff].divisor);

  if (atkAbility === "ABILITY_COMPOUND_EYES") calc = Math.floor((calc * 130) / 100);
  else if (atkAbility === "ABILITY_VICTORY_STAR") calc = Math.floor((calc * 110) / 100);
  if (IsBattlerAlive(BATTLE_PARTNER(battlerAtk)) && GetBattlerAbility(BATTLE_PARTNER(battlerAtk)) === "ABILITY_VICTORY_STAR")
    calc = Math.floor((calc * 110) / 100);

  if (defAbility === "ABILITY_SAND_VEIL" && WEATHER_HAS_EFFECT() && G.battleWeather & C.WEATHER_SANDSTORM_ANY)
    calc = Math.floor((calc * 80) / 100);
  else if (defAbility === "ABILITY_SNOW_CLOAK" && WEATHER_HAS_EFFECT() && G.battleWeather & C.WEATHER_HAIL_ANY)
    calc = Math.floor((calc * 80) / 100);
  else if (defAbility === "ABILITY_TANGLED_FEET" && G.battleMons[battlerDef].status2 & C.STATUS2_CONFUSION)
    calc = Math.floor((calc * 50) / 100);

  if (atkAbility === "ABILITY_HUSTLE" && IS_MOVE_PHYSICAL(move)) calc = Math.floor((calc * 80) / 100);

  if (defHoldEffect === "HOLD_EFFECT_EVASION_UP") calc = Math.floor((calc * (100 - defParam)) / 100);

  if (atkHoldEffect === "HOLD_EFFECT_WIDE_LENS") calc = Math.floor((calc * (100 + atkParam)) / 100);
  else if (atkHoldEffect === "HOLD_EFFECT_ZOOM_LENS" && GetBattlerTurnOrderNum(battlerAtk) > GetBattlerTurnOrderNum(battlerDef)) {
    // Quirk: a stray `;` ends this else-if in the C, so the line below runs for every move and item.
  }
  calc = Math.floor((calc * (100 + atkParam)) / 100);

  return calc >>> 0;
}

export function IsSemiInvulnerable(battlerDef: number, move: string): boolean {
  if (G.statuses3[battlerDef] & C.STATUS3_PHANTOM_FORCE) return true;
  else if (!moveHasFlag(move, "FLAG_DMG_IN_AIR") && G.statuses3[battlerDef] & C.STATUS3_ON_AIR) return true;
  else if (!moveHasFlag(move, "FLAG_DMG_UNDERWATER") && G.statuses3[battlerDef] & C.STATUS3_UNDERWATER) return true;
  else if (!moveHasFlag(move, "FLAG_DMG_UNDERGROUND") && G.statuses3[battlerDef] & C.STATUS3_UNDERGROUND) return true;
  return false;
}

export function IsMoveEncouragedToHit(battlerAtk: number, battlerDef: number, move: string): boolean {
  // No Guard (and Toxic from a Poison type) hit even semi-invulnerable targets.
  if (AI_GetAbility(battlerDef) === "ABILITY_NO_GUARD" || AI_GetAbility(battlerAtk) === "ABILITY_NO_GUARD") return true;

  if (C.B_TOXIC_NEVER_MISS >= C.GEN_6 && gBattleMoves(move).effect === "EFFECT_TOXIC" && IS_BATTLER_OF_TYPE(battlerAtk, "Poison"))
    return true;

  if (IsSemiInvulnerable(battlerDef, move)) return false;

  // Sure hit (Lock-On, Mind Reader, Telekinesis).
  if (G.statuses3[battlerDef] & C.STATUS3_ALWAYS_HITS || G.disableStructs[battlerDef].battlerWithSureHit === battlerAtk)
    return true;

  // Thunder/Hurricane in sun.
  if (AI_WeatherHasEffect() && (G.battleWeather & C.WEATHER_SUN_ANY)
    && (gBattleMoves(move).effect === "EFFECT_THUNDER" || gBattleMoves(move).effect === "EFFECT_HURRICANE"))
    return false;

  if ((AI_WeatherHasEffect()
      && (((G.battleWeather & C.WEATHER_RAIN_ANY)
          && (gBattleMoves(move).effect === "EFFECT_THUNDER" || gBattleMoves(move).effect === "EFFECT_HURRICANE"))
        || ((G.battleWeather & C.WEATHER_HAIL_ANY) && move === "MOVE_BLIZZARD")))
    || gBattleMoves(move).effect === "EFFECT_VITAL_THROW"
    || gBattleMoves(move).accuracy === 0
    || (C.B_MINIMIZE_DMG_ACC >= C.GEN_6 && (G.statuses3[battlerDef] & C.STATUS3_MINIMIZED) && moveHasFlag(move, "FLAG_DMG_MINIMIZE")))
    return true;

  return false;
}

export function ShouldTryOHKO(battlerAtk: number, battlerDef: number, atkAbility: string, defAbility: string,
  accuracy: number, move: string): boolean {
  const holdEffect = AI_GetHoldEffect(battlerDef);

  // Not modelled: gPotentialItemEffectBattler = battlerDef.
  if (holdEffect === "HOLD_EFFECT_FOCUS_SASH" && AtMaxHp(battlerDef)) return false;

  if (!DoesBattlerIgnoreAbilityChecks(atkAbility, move) && defAbility === "ABILITY_STURDY") return false;

  const atkLevel = G.battleMons[battlerAtk].level, defLevel = G.battleMons[battlerDef].level;
  if ((((G.statuses3[battlerDef] & C.STATUS3_ALWAYS_HITS) && G.disableStructs[battlerDef].battlerWithSureHit === battlerAtk)
      || atkAbility === "ABILITY_NO_GUARD" || defAbility === "ABILITY_NO_GUARD")
    && atkLevel >= defLevel) {
    return true;
  } else {
    // Roll against the OHKO accuracy. odds is a u16; Random() % 100 + 1 < odds  <=>  Random() % 100 < odds - 1.
    const odds = toU16(accuracy + (atkLevel - defLevel));
    if (G.rng.below(100, odds - 1) && atkLevel >= defLevel) return true;
  }
  return false;
}

// ---------- weather setters ----------

export function ShouldSetSandstorm(battler: number, ability: string, holdEffect: string): boolean {
  if (!AI_WeatherHasEffect()) return false;
  else if (G.battleWeather & C.WEATHER_SANDSTORM_ANY) return false;

  if (ability === "ABILITY_SAND_VEIL"
    || ability === "ABILITY_SAND_RUSH"
    || ability === "ABILITY_SAND_FORCE"
    || ability === "ABILITY_OVERCOAT"
    || ability === "ABILITY_MAGIC_GUARD"
    || holdEffect === "HOLD_EFFECT_SAFETY_GOGGLES"
    || IS_BATTLER_OF_TYPE(battler, "Rock")
    || IS_BATTLER_OF_TYPE(battler, "Steel")
    || IS_BATTLER_OF_TYPE(battler, "Ground")
    || HasMoveEffect(battler, "EFFECT_SHORE_UP")
    || HasMoveEffect(battler, "EFFECT_WEATHER_BALL"))
    return true;
  return false;
}

export function ShouldSetHail(battler: number, ability: string, holdEffect: string): boolean {
  if (!AI_WeatherHasEffect()) return false;
  else if (G.battleWeather & C.WEATHER_HAIL_ANY) return false;

  if (ability === "ABILITY_SNOW_CLOAK"
    || ability === "ABILITY_ICE_BODY"
    || ability === "ABILITY_FORECAST"
    || ability === "ABILITY_SLUSH_RUSH"
    || ability === "ABILITY_MAGIC_GUARD"
    || ability === "ABILITY_OVERCOAT"
    || holdEffect === "HOLD_EFFECT_SAFETY_GOGGLES"
    || IS_BATTLER_OF_TYPE(battler, "Ice")
    || HasMove(battler, "MOVE_BLIZZARD")
    || HasMoveEffect(battler, "EFFECT_AURORA_VEIL")
    || HasMoveEffect(battler, "EFFECT_WEATHER_BALL"))
    return true;
  return false;
}

export function ShouldSetRain(battlerAtk: number, atkAbility: string, holdEffect: string): boolean {
  if (!AI_WeatherHasEffect()) return false;
  else if (G.battleWeather & C.WEATHER_RAIN_ANY) return false;

  if (holdEffect !== "HOLD_EFFECT_UTILITY_UMBRELLA"
    && (atkAbility === "ABILITY_SWIFT_SWIM"
      || atkAbility === "ABILITY_FORECAST"
      || atkAbility === "ABILITY_HYDRATION"
      || atkAbility === "ABILITY_RAIN_DISH"
      || atkAbility === "ABILITY_DRY_SKIN"
      || HasMoveEffect(battlerAtk, "EFFECT_THUNDER")
      || HasMoveEffect(battlerAtk, "EFFECT_HURRICANE")
      || HasMoveEffect(battlerAtk, "EFFECT_WEATHER_BALL")
      || HasMoveWithType(battlerAtk, "Water")))
    return true;
  return false;
}

export function ShouldSetSun(battlerAtk: number, atkAbility: string, holdEffect: string): boolean {
  if (!AI_WeatherHasEffect()) return false;
  else if (G.battleWeather & C.WEATHER_SUN_ANY) return false;

  if (holdEffect !== "HOLD_EFFECT_UTILITY_UMBRELLA"
    && (atkAbility === "ABILITY_CHLOROPHYLL"
      || atkAbility === "ABILITY_FLOWER_GIFT"
      || atkAbility === "ABILITY_FORECAST"
      || atkAbility === "ABILITY_LEAF_GUARD"
      || atkAbility === "ABILITY_SOLAR_POWER"
      || atkAbility === "ABILITY_HARVEST"
      || HasMoveEffect(battlerAtk, "EFFECT_SOLARBEAM")
      || HasMoveEffect(battlerAtk, "EFFECT_MORNING_SUN")
      || HasMoveEffect(battlerAtk, "EFFECT_SYNTHESIS")
      || HasMoveEffect(battlerAtk, "EFFECT_MOONLIGHT")
      || HasMoveEffect(battlerAtk, "EFFECT_WEATHER_BALL")
      || HasMoveEffect(battlerAtk, "EFFECT_GROWTH")
      || HasMoveWithType(battlerAtk, "Fire")))
    return true;
  return false;
}

// ---------- protect ----------

/**
 * Score adjustments for a protecting move. The C takes `s16 *score` and edits it; here the score goes in and the
 * new score is returned: `score = ProtectChecks(atk, def, move, predictedMove, score)`.
 */
export function ProtectChecks(battlerAtk: number, battlerDef: number, _move: string, predictedMove: string, score: number): number {
  // The C reads the predicted move's effect and the target's ability into unused locals. The ability read is kept
  // because it can make a random guess (AI_GetAbility).
  AI_GetAbility(battlerDef);
  const uses = G.disableStructs[battlerAtk].protectUses;

  if (uses === 0) {
    if (isRealMove(predictedMove) && !IS_MOVE_STATUS(predictedMove)) score += 2;
    else if (G.rng.below(256, 100)) score++;
  } else {
    if (IsDoubleBattle()) score -= 2 * Math.min(uses, 3);
    else score -= Math.min(uses, 3);
  }

  if (G.battleMons[battlerAtk].status1 & (C.STATUS1_PSN_ANY | C.STATUS1_BURN)
    || G.battleMons[battlerAtk].status2 & (C.STATUS2_CURSED | C.STATUS2_INFATUATION)
    || G.statuses3[battlerAtk] & (C.STATUS3_PERISH_SONG | C.STATUS3_LEECHSEED | C.STATUS3_YAWN))
    score--;

  if (G.battleMons[battlerDef].status1 & C.STATUS1_TOXIC_POISON
    || G.battleMons[battlerDef].status2 & (C.STATUS2_CURSED | C.STATUS2_INFATUATION)
    || G.statuses3[battlerDef] & (C.STATUS3_PERISH_SONG | C.STATUS3_LEECHSEED | C.STATUS3_YAWN))
    score += 2;

  // s16 in the C.
  return ((score & 0xffff) ^ 0x8000) - 0x8000;
}

// ---------- stat stages ----------

export function ShouldLowerStat(battler: number, battlerAbility: string, stat: number): boolean {
  const stage = G.battleMons[battler].statStages[stat];
  if ((stage > MIN_STAT_STAGE && battlerAbility !== "ABILITY_CONTRARY")
    || (battlerAbility === "ABILITY_CONTRARY" && stage < MAX_STAT_STAGE)) {
    if (battlerAbility === "ABILITY_CLEAR_BODY"
      || battlerAbility === "ABILITY_WHITE_SMOKE"
      || battlerAbility === "ABILITY_FULL_METAL_BODY")
      return false;
    if (stat === STAT_ATK && (battlerAbility === "ABILITY_HYPER_CUTTER" || battlerAbility === "ABILITY_DEFIANT")) return false;
    if (stat === STAT_DEF && battlerAbility === "ABILITY_BIG_PECKS") return false;
    if (stat === STAT_SPATK && battlerAbility === "ABILITY_COMPETITIVE") return false;
    return true;
  }
  return false;
}

export function BattlerStatCanRise(battler: number, battlerAbility: string, stat: number): boolean {
  const stage = G.battleMons[battler].statStages[stat];
  return (stage < MAX_STAT_STAGE && battlerAbility !== "ABILITY_CONTRARY")
    || (battlerAbility === "ABILITY_CONTRARY" && stage > MIN_STAT_STAGE);
}

export function AreBattlersStatsMaxed(battlerId: number): boolean {
  for (let i = STAT_ATK; i < NUM_BATTLE_STATS; i++) {
    if (G.battleMons[battlerId].statStages[i] < MAX_STAT_STAGE) return false;
  }
  return true;
}

export function AnyStatIsRaised(battlerId: number): boolean {
  for (let i = STAT_ATK; i < NUM_BATTLE_STATS; i++) {
    if (G.battleMons[battlerId].statStages[i] > DEFAULT_STAT_STAGE) return true;
  }
  return false;
}

export function CountPositiveStatStages(battlerId: number): number {
  let count = 0;
  for (let i = STAT_ATK; i < NUM_BATTLE_STATS; i++) {
    if (G.battleMons[battlerId].statStages[i] > DEFAULT_STAT_STAGE) count++;
  }
  return count;
}

export function CountNegativeStatStages(battlerId: number): number {
  let count = 0;
  for (let i = STAT_ATK; i < NUM_BATTLE_STATS; i++) {
    if (G.battleMons[battlerId].statStages[i] < DEFAULT_STAT_STAGE) count++;
  }
  return count;
}

/** No point lowering stats when the AI moves first and can already KO (only with AI_FLAG_TRY_TO_FAINT). */
const canKillFirst = (battlerAtk: number, battlerDef: number) =>
  IsAiFaster(AI_CHECK_FASTER) && (G.ai.aiFlags & C.AI_FLAG_TRY_TO_FAINT) !== 0 && CanAIFaintTarget(battlerAtk, battlerDef, 0);

export function ShouldLowerAttack(battlerAtk: number, battlerDef: number, defAbility: string): boolean {
  if (canKillFirst(battlerAtk, battlerDef)) return false;

  if (G.battleMons[battlerDef].statStages[STAT_ATK] > 4
    && HasMoveWithSplit(battlerDef, "SPLIT_PHYSICAL")
    && defAbility !== "ABILITY_CONTRARY"
    && defAbility !== "ABILITY_CLEAR_BODY"
    && defAbility !== "ABILITY_WHITE_SMOKE"
    && defAbility !== "ABILITY_FULL_METAL_BODY"
    && defAbility !== "ABILITY_HYPER_CUTTER")
    return true;
  return false;
}

export function ShouldLowerDefense(battlerAtk: number, battlerDef: number, defAbility: string): boolean {
  if (canKillFirst(battlerAtk, battlerDef)) return false;

  if (G.battleMons[battlerDef].statStages[STAT_DEF] > 4
    && HasMoveWithSplit(battlerAtk, "SPLIT_PHYSICAL")
    && defAbility !== "ABILITY_CONTRARY"
    && defAbility !== "ABILITY_CLEAR_BODY"
    && defAbility !== "ABILITY_WHITE_SMOKE"
    && defAbility !== "ABILITY_FULL_METAL_BODY"
    && defAbility !== "ABILITY_BIG_PECKS")
    return true;
  return false;
}

export function ShouldLowerSpeed(battlerAtk: number, battlerDef: number, defAbility: string): boolean {
  if (canKillFirst(battlerAtk, battlerDef)) return false;

  if (IsAiFaster(AI_CHECK_SLOWER)
    && defAbility !== "ABILITY_CONTRARY"
    && defAbility !== "ABILITY_CLEAR_BODY"
    && defAbility !== "ABILITY_FULL_METAL_BODY"
    && defAbility !== "ABILITY_WHITE_SMOKE")
    return true;
  return false;
}

export function ShouldLowerSpAtk(battlerAtk: number, battlerDef: number, defAbility: string): boolean {
  if (canKillFirst(battlerAtk, battlerDef)) return false;

  if (G.battleMons[battlerDef].statStages[STAT_SPATK] > 4
    && HasMoveWithSplit(battlerDef, "SPLIT_SPECIAL")
    && defAbility !== "ABILITY_CONTRARY"
    && defAbility !== "ABILITY_CLEAR_BODY"
    && defAbility !== "ABILITY_FULL_METAL_BODY"
    && defAbility !== "ABILITY_WHITE_SMOKE")
    return true;
  return false;
}

export function ShouldLowerSpDef(battlerAtk: number, battlerDef: number, defAbility: string): boolean {
  if (canKillFirst(battlerAtk, battlerDef)) return false;

  if (G.battleMons[battlerDef].statStages[STAT_SPDEF] > 4
    && HasMoveWithSplit(battlerAtk, "SPLIT_SPECIAL")
    && defAbility !== "ABILITY_CONTRARY"
    && defAbility !== "ABILITY_CLEAR_BODY"
    && defAbility !== "ABILITY_FULL_METAL_BODY"
    && defAbility !== "ABILITY_WHITE_SMOKE")
    return true;
  return false;
}

export function ShouldLowerAccuracy(battlerAtk: number, battlerDef: number, defAbility: string): boolean {
  if (canKillFirst(battlerAtk, battlerDef)) return false;

  if (defAbility !== "ABILITY_CONTRARY"
    && defAbility !== "ABILITY_CLEAR_BODY"
    && defAbility !== "ABILITY_WHITE_SMOKE"
    && defAbility !== "ABILITY_FULL_METAL_BODY"
    && defAbility !== "ABILITY_KEEN_EYE")
    return true;
  return false;
}

export function ShouldLowerEvasion(battlerAtk: number, battlerDef: number, defAbility: string): boolean {
  if (canKillFirst(battlerAtk, battlerDef)) return false;

  if (G.battleMons[battlerDef].statStages[STAT_EVASION] > DEFAULT_STAT_STAGE
    && defAbility !== "ABILITY_CONTRARY"
    && defAbility !== "ABILITY_CLEAR_BODY"
    && defAbility !== "ABILITY_FULL_METAL_BODY"
    && defAbility !== "ABILITY_WHITE_SMOKE")
    return true;
  return false;
}

export function CanIndexMoveFaintTarget(battlerAtk: number, battlerDef: number, index: number, numHits: number): boolean {
  let dmg = G.ai.simulatedDmg[battlerAtk][battlerDef][index];
  if (numHits) dmg *= numHits;
  return G.battleMons[battlerDef].hp <= dmg;
}
