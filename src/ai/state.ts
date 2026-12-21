// The game's battle state as the AI reads it, mirrored from include/battle.h so the AI port reads like the C:
//   gBattleMons[b].status1 & STATUS1_SLEEP   →   G.battleMons[b].status1 & C.STATUS1_SLEEP
// Battler ids follow the game: 0 player left, 1 opponent left, 2 player right, 3 opponent right.
// Side = id & 1 (B_SIDE_PLAYER 0, B_SIDE_OPPONENT 1); partner = id ^ 2.
// Strings stand in for the game's ids: "MOVE_TACKLE", "ABILITY_LEVITATE", "ITEM_LEFTOVERS",
// "HOLD_EFFECT_LEFTOVERS", "EFFECT_HIT", "SPECIES_SWAMPERT", and type names ("Fire", "Mystery").
// Empty values are "MOVE_NONE", "ABILITY_NONE", "ITEM_NONE", "HOLD_EFFECT_NONE".

import constants from "../../data-source/generated/inclement/constants.json" with { type: "json" };
import type { Stats } from "../data/inclement.ts";
import type { Rng } from "./rng.ts";

/** Numeric #defines from the game's headers (status bits, flags, config). */
export const C = constants;

export const MAX_BATTLERS_COUNT = 4;
export const MAX_MON_MOVES = 4;
export const PARTY_SIZE = 6;
export const B_SIDE_PLAYER = 0;
export const B_SIDE_OPPONENT = 1;
/** gStatStages / statStages indices. */
export const STAT_HP = 0, STAT_ATK = 1, STAT_DEF = 2, STAT_SPEED = 3, STAT_SPATK = 4, STAT_SPDEF = 5,
  STAT_ACC = 6, STAT_EVASION = 7;
export const DEFAULT_STAT_STAGE = 6, MIN_STAT_STAGE = 0, MAX_STAT_STAGE = 12;

/** struct BattlePokemon */
export interface BattleMon {
  species: string;
  level: number;
  hp: number;
  maxHP: number;
  attack: number;
  defense: number;
  speed: number;
  spAttack: number;
  spDefense: number;
  moves: string[]; // always 4, "MOVE_NONE" for empty
  pp: number[]; // always 4
  ability: string;
  item: string;
  type1: string;
  type2: string;
  type3: string; // "Mystery" = none
  /** 8 entries, DEFAULT_STAT_STAGE (6) = no change. */
  statStages: number[];
  status1: number;
  status2: number;
  gender: "M" | "F" | "N";
  friendship: number;
  personality: number;
  ivs: Stats;
}

/** A party member (struct Pokemon via GetMonData). */
export interface PartyMon {
  species: string;
  level: number;
  hp: number;
  maxHP: number;
  stats: Stats; // stats.hp = max HP
  moves: string[]; // 4
  pp: number[]; // 4
  abilityNum: number;
  /** The resolved ability (GetMonAbility). */
  ability: string;
  heldItem: string;
  /** status1 bits (MON_DATA_STATUS). */
  status: number;
  nature: string;
  ivs: Stats;
  evs: Stats;
  gender: "M" | "F" | "N";
  friendship: number;
  isEgg: boolean;
}

/** struct DisableStruct (fields the AI reads). */
export interface DisableStruct {
  disabledMove: string;
  disableTimer: number;
  encoredMove: string;
  encoredMovePos: number;
  encoreTimer: number;
  protectUses: number;
  stockpileCounter: number;
  substituteHP: number;
  perishSongTimer: number;
  furyCutterCounter: number;
  rolloutTimer: number;
  chargeTimer: number;
  tauntTimer: number;
  battlerPreventingEscape: number;
  battlerWithSureHit: number;
  /** 2 = switched in this turn, 1 = first turn out, 0 later. */
  isFirstTurn: number;
  truantCounter: number;
  rechargeTimer: number;
  autotomizeCount: number;
  slowStartTimer: number;
  embargoTimer: number;
  magnetRiseTimer: number;
  telekinesisTimer: number;
  healBlockTimer: number;
  laserFocusTimer: number;
  throatChopTimer: number;
  wrapTurns: number;
  noRetreat: boolean;
  tarShot: boolean;
  octolock: boolean;
}

/** struct ProtectStruct (fields the AI reads). */
export interface ProtectStruct {
  protected: boolean;
  endured: boolean;
  helpingHand: boolean;
  physicalDmg: number;
  specialDmg: number;
  physicalBattlerId: number;
  specialBattlerId: number;
}

/** struct SideTimer */
export interface SideTimer {
  reflectTimer: number;
  lightscreenTimer: number;
  mistTimer: number;
  safeguardTimer: number;
  followmeTimer: number;
  followmeTarget: number;
  spikesAmount: number;
  toxicSpikesAmount: number;
  stealthRockAmount: number;
  stickyWebAmount: number;
  auroraVeilTimer: number;
  luckyChantTimer: number;
  tailwindTimer: number;
}

export interface FieldTimer {
  mudSportTimer: number;
  waterSportTimer: number;
  wonderRoomTimer: number;
  magicRoomTimer: number;
  trickRoomTimer: number;
  terrainTimer: number;
  gravityTimer: number;
  fairyLockTimer: number;
}

export interface WishFutureKnock {
  futureSightCounter: number[];
  wishCounter: number[];
  weatherDuration: number;
  knockedOffMons: number[]; // per side, bit per party slot
}

/** struct BattleHistory: what the AI has seen of each battler. */
export interface BattleHistory {
  abilities: string[]; // 4
  itemEffects: string[]; // 4, hold effects ("HOLD_EFFECT_NONE" = unknown)
  usedMoves: string[][]; // [4][4]
  moveHistory: string[][]; // [4][3]
  moveHistoryIndex: number[]; // 4
  trainerItems: string[];
  itemsNo: number;
}

/** struct AiLogicData (AI_DATA) */
export interface AiLogicData {
  atkAbility: string;
  atkItem: string;
  atkHoldEffect: string;
  atkParam: number;
  atkSpecies: string;
  defAbility: string;
  defItem: string;
  defHoldEffect: string;
  defParam: number;
  defSpecies: string;
  battlerAtkPartner: number;
  partnerMove: string;
  atkPartnerAbility: string;
  atkPartnerHoldEffect: string;
  targetSameSide: boolean;
  battlerDefPartner: number;
  defPartnerAbility: string;
  defPartnerHoldEffect: string;
}

/** struct AI_ThinkingStruct (AI_THINKING_STRUCT). score[] is s8 in the game: see setScoreS8. */
export interface AiThinking {
  data: AiLogicData;
  movesetIndex: number;
  moveConsidered: string;
  score: number[]; // 4
  aiFlags: number;
  aiAction: number;
  aiLogicId: number;
  simulatedDmg: number[][][]; // [attacker][target][moveIndex]
  switchMon: boolean;
}

/** The parts of struct BattleStruct the AI reads or writes. */
export interface BattleStructPart {
  /** SetTypeBeforeUsingMove result: a type name, or "" when the move keeps its own type (GET_MOVE_TYPE). */
  dynamicMoveType: string;
  wrappedBy: number[];
  chosenMovePositions: number[];
  moveTarget: number[];
  monToSwitchIntoId: number[];
  AI_monToSwitchIntoId: number[];
  AI_itemType: number[];
  AI_itemFlags: number[];
  chosenItem: string[];
  aiFinalScore: number[][][];
  aiSimulatedDamage: number[][][];
  palaceFlags: number;
  safariEscapeFactor: number;
}

/** Everything the AI can read: the game's globals. */
export interface BattleState {
  battleMons: BattleMon[]; // 4 (unused slots: hp 0)
  battlersCount: number; // 2 singles, 4 doubles
  absentBattlerFlags: number;
  battleTypeFlags: number;
  battleTurnCounter: number;
  statuses3: number[];
  statuses4: number[];
  disableStructs: DisableStruct[];
  protectStructs: ProtectStruct[];
  sideStatuses: number[]; // 2
  sideTimers: SideTimer[]; // 2
  fieldStatuses: number;
  /** FlagGet(B_FLAG_INVERSE_BATTLE): an event flag, not battle state, but GetTypeModifier reads it. */
  inverseBattle?: boolean;
  fieldTimers: FieldTimer;
  battleWeather: number;
  wishFutureKnock: WishFutureKnock;
  lastMoves: string[];
  lastLandedMoves: string[];
  lastHitBy: number[];
  lastResultingMoves: string[];
  chosenMoveByBattler: string[];
  lockedMoves: string[];
  battlerPartyIndexes: number[];
  playerParty: PartyMon[];
  enemyParty: PartyMon[];
  /** gBattleResources->flags->flags[b]: RESOURCE_FLAG_* */
  resourceFlags: number[];
  battleStruct: BattleStructPart;
  history: BattleHistory;
  ai: AiThinking;
  /** Trainer id (TRAINER_*) of the opponent, for gTrainers lookups. */
  trainerA: string;
  trainerB: string;
  battlerAttacker: number;
  battlerTarget: number;
  activeBattler: number;
  /** sBattler_AI */
  battlerAI: number;
  currentMove: string;
  /** gBattleStruct->... and other per-turn odds and ends */
  moveResultFlags: number;
  rng: Rng;
}

/** The current state. The AI code reads and writes it like the game's globals. */
export let G: BattleState;
export function setState(s: BattleState): void {
  G = s;
}

// ---------- Small helpers that are macros in the game ----------

export const GetBattlerSide = (b: number) => b & 1;
export const GetBattlerPosition = (b: number) => b;
export const GetBattlerAtPosition = (pos: number) => pos;
export const BATTLE_PARTNER = (b: number) => b ^ 2;
export const BATTLE_OPPOSITE = (b: number) => b ^ 1;
/** FOE(battler) from battle_ai_util.h */
export const FOE = (b: number) => (b ^ 1) & 1;
export const IsBattlerAlive = (b: number) =>
  b < G.battlersCount && G.battleMons[b].hp !== 0 && !(G.absentBattlerFlags & (1 << b));
export const IsDoubleBattle = () => (G.battleTypeFlags & C.BATTLE_TYPE_DOUBLE) !== 0;
export const gBitTable = (i: number) => 1 << i;
/** Signed 8-bit wrap: AI_THINKING_STRUCT->score[] is s8. */
export const toS8 = (v: number) => ((((v | 0) & 0xff) ^ 0x80) - 0x80);
/** Unsigned 8-bit wrap (u8 locals). */
export const toU8 = (v: number) => (v | 0) & 0xff;
export const toU16 = (v: number) => (v | 0) & 0xffff;
/** C integer division (truncates toward zero). */
export const idiv = (a: number, b: number) => Math.trunc(a / b);

/** BATTLER_MAX_HP */
export const BATTLER_MAX_HP = (b: number) => G.battleMons[b].hp === G.battleMons[b].maxHP;

/** The party of a battler's side. */
export const partyOf = (b: number) => (GetBattlerSide(b) === B_SIDE_PLAYER ? G.playerParty : G.enemyParty);

// ---------- Defaults for building a state ----------

export const emptyDisable = (): DisableStruct => ({
  disabledMove: "MOVE_NONE", disableTimer: 0, encoredMove: "MOVE_NONE", encoredMovePos: 0, encoreTimer: 0,
  protectUses: 0, stockpileCounter: 0, substituteHP: 0, perishSongTimer: 0, furyCutterCounter: 0, rolloutTimer: 0,
  chargeTimer: 0, tauntTimer: 0, battlerPreventingEscape: 0, battlerWithSureHit: 0, isFirstTurn: 0, truantCounter: 0,
  rechargeTimer: 0, autotomizeCount: 0, slowStartTimer: 0, embargoTimer: 0, magnetRiseTimer: 0, telekinesisTimer: 0,
  healBlockTimer: 0, laserFocusTimer: 0, throatChopTimer: 0, wrapTurns: 0, noRetreat: false, tarShot: false,
  octolock: false,
});
export const emptyProtect = (): ProtectStruct => ({
  protected: false, endured: false, helpingHand: false, physicalDmg: 0, specialDmg: 0, physicalBattlerId: 0,
  specialBattlerId: 0,
});
export const emptySideTimer = (): SideTimer => ({
  reflectTimer: 0, lightscreenTimer: 0, mistTimer: 0, safeguardTimer: 0, followmeTimer: 0, followmeTarget: 0,
  spikesAmount: 0, toxicSpikesAmount: 0, stealthRockAmount: 0, stickyWebAmount: 0, auroraVeilTimer: 0,
  luckyChantTimer: 0, tailwindTimer: 0,
});
export const emptyAiLogicData = (): AiLogicData => ({
  atkAbility: "ABILITY_NONE", atkItem: "ITEM_NONE", atkHoldEffect: "HOLD_EFFECT_NONE", atkParam: 0,
  atkSpecies: "SPECIES_NONE", defAbility: "ABILITY_NONE", defItem: "ITEM_NONE", defHoldEffect: "HOLD_EFFECT_NONE",
  defParam: 0, defSpecies: "SPECIES_NONE", battlerAtkPartner: 0, partnerMove: "MOVE_NONE",
  atkPartnerAbility: "ABILITY_NONE", atkPartnerHoldEffect: "HOLD_EFFECT_NONE", targetSameSide: false,
  battlerDefPartner: 0, defPartnerAbility: "ABILITY_NONE", defPartnerHoldEffect: "HOLD_EFFECT_NONE",
});
const grid = <T,>(a: number, b: number, f: () => T): T[][] => Array.from({ length: a }, () => Array.from({ length: b }, f));
export const emptyAiThinking = (aiFlags: number): AiThinking => ({
  data: emptyAiLogicData(), movesetIndex: 0, moveConsidered: "MOVE_NONE", score: [0, 0, 0, 0], aiFlags, aiAction: 0,
  aiLogicId: 0, simulatedDmg: Array.from({ length: 4 }, () => grid(4, 4, () => 0)), switchMon: false,
});
export const emptyHistory = (): BattleHistory => ({
  abilities: Array(4).fill("ABILITY_NONE"), itemEffects: Array(4).fill("HOLD_EFFECT_NONE"),
  usedMoves: grid(4, 4, () => "MOVE_NONE"), moveHistory: grid(4, 3, () => "MOVE_NONE"), moveHistoryIndex: [0, 0, 0, 0],
  trainerItems: [], itemsNo: 0,
});
export const emptyBattleStruct = (): BattleStructPart => ({
  dynamicMoveType: "", wrappedBy: [0, 0, 0, 0], chosenMovePositions: [0, 0, 0, 0], moveTarget: [0, 0, 0, 0],
  monToSwitchIntoId: [6, 6, 6, 6], AI_monToSwitchIntoId: [6, 6, 6, 6], AI_itemType: [0, 0], AI_itemFlags: [0, 0],
  chosenItem: Array(4).fill("ITEM_NONE"),
  aiFinalScore: Array.from({ length: 4 }, () => grid(4, 4, () => 0)),
  aiSimulatedDamage: Array.from({ length: 4 }, () => grid(4, 4, () => 0)), palaceFlags: 0, safariEscapeFactor: 0,
});
