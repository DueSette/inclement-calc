// Builds the game state the AI reads (state.ts) from what the calculator knows: both parties, who is out,
// the field, and what the AI has seen of the player's Pokémon.

import { moves as allMoves, species as allSpecies, trainers, type Stats } from "../data/inclement.ts";
import type { Side, Status, Terrain, WeatherKind, WeatherSource } from "../engine/battle.ts";
import { calcStats } from "../engine/stats.ts";
import { ItemId_GetHoldEffect } from "./data.ts";
import {
  C, emptyAiThinking, emptyBattleStruct, emptyDisable, emptyHistory, emptyProtect, emptySideTimer, type BattleMon,
  type BattleState, type PartyMon,
} from "./state.ts";
import { Rng } from "./rng.ts";

export interface ScenarioMon {
  species: string;
  level: number;
  nature: string;
  ivs: Stats;
  evs: Stats;
  ability: string;
  abilityNum?: number;
  item: string | null;
  moves: string[];
  /** Remaining PP; default full. */
  pp?: number[];
  hp: number;
  status: Status;
  /** Stat stages -6..+6 (only for Pokémon on the field). */
  stages?: Partial<Record<"atk" | "def" | "spa" | "spd" | "spe" | "acc" | "eva", number>>;
  friendship?: number;
  gender?: "M" | "F" | "N";
}

export interface ScenarioSide {
  party: ScenarioMon[];
  /** Party index of the Pokémon on the field (two in doubles). */
  active: number[];
  side: Side;
}

export interface Scenario {
  doubles: boolean;
  player: ScenarioSide;
  /** trainerB: the partner in a two-trainer battle (BATTLE_TYPE_TWO_OPPONENTS): party slots 3-5 are its. */
  enemy: ScenarioSide & { trainer: string; trainerB?: string };
  weather: WeatherKind;
  weatherSource: WeatherSource;
  terrain: Terrain;
  trickRoom?: boolean;
  /** Inverse battle (B_FLAG_INVERSE_BATTLE). */
  inverse?: boolean;
  gravity?: boolean;
  /** What the AI has seen of each player battler on the field (index = position in player.active). */
  knowledge: { abilityKnown: boolean; itemKnown: boolean; seenMoves: string[] }[];
  /** Last move each battler on the field used (battler ids 0-3), "MOVE_NONE" if none. */
  lastMoves?: string[];
  /** Move that last landed on each battler (gLastLandedMoves), "MOVE_NONE" if none. */
  lastLanded?: string[];
  /** Battler id that last hit each battler (gLastHitBy), 0xff if none. */
  lastHitBy?: number[];
  /** Move each battler (ids 0-3) is locked into by Encore, "" if none. */
  encored?: string[];
  /** Move each battler (ids 0-3) can't use (Disable, Cursed Body), "" if none. */
  disabled?: string[];
  /** Turns each battler has been on the field (0 = just came in this turn). */
  turnsOut?: number[];
  battleTurn?: number;
}

const STAGE_KEYS = ["atk", "def", "spe", "spa", "spd", "acc", "eva"] as const; // statStages[1..7]

export function status1Bits(s: Status): number {
  switch (s) {
    case "slp": return 2; // two turns of sleep left
    case "psn": return C.STATUS1_POISON;
    case "tox": return C.STATUS1_TOXIC_POISON;
    case "brn": return C.STATUS1_BURN;
    case "frz": return C.STATUS1_FREEZE;
    case "par": return C.STATUS1_PARALYSIS;
    default: return 0;
  }
}

function genderOf(m: ScenarioMon): "M" | "F" | "N" {
  if (m.gender) return m.gender;
  // genderRatio is % female; null = genderless. Mixed species: we assume male (the game decides by personality).
  const r = allSpecies[m.species]?.genderRatio as number | null | undefined;
  if (r === null || r === undefined) return "N";
  return r >= 100 ? "F" : "M";
}

function fourMoves(list: string[]): string[] {
  const out = list.map((m) => m || "MOVE_NONE");
  while (out.length < 4) out.push("MOVE_NONE");
  return out.slice(0, 4);
}

function toParty(m: ScenarioMon): PartyMon {
  const stats = calcStats(m.species, m.level, m.ivs, m.evs, m.nature);
  const moves = fourMoves(m.moves);
  return {
    species: m.species, level: m.level, hp: Math.min(m.hp, stats.hp), maxHP: stats.hp, stats, moves,
    pp: m.pp ?? moves.map((mv) => allMoves[mv]?.pp ?? 0), abilityNum: m.abilityNum ?? 0, ability: m.ability,
    heldItem: m.item ?? "ITEM_NONE", status: status1Bits(m.status), nature: m.nature, ivs: m.ivs, evs: m.evs,
    gender: genderOf(m), friendship: m.friendship ?? 255, isEgg: false,
  };
}

function toBattleMon(p: PartyMon, m: ScenarioMon): BattleMon {
  const types = allSpecies[p.species].types;
  const statStages = [6, 6, 6, 6, 6, 6, 6, 6];
  STAGE_KEYS.forEach((k, i) => (statStages[i + 1] = 6 + (m.stages?.[k] ?? 0)));
  return {
    species: p.species, level: p.level, hp: p.hp, maxHP: p.maxHP, attack: p.stats.atk, defense: p.stats.def,
    speed: p.stats.spe, spAttack: p.stats.spa, spDefense: p.stats.spd, moves: [...p.moves], pp: [...p.pp],
    ability: p.ability, item: p.heldItem, type1: types[0], type2: types[1] ?? types[0], type3: "Mystery",
    statStages, status1: p.status, status2: 0, gender: p.gender, friendship: p.friendship, personality: 0, ivs: p.ivs,
  };
}

const EMPTY_MON: BattleMon = {
  species: "SPECIES_NONE", level: 1, hp: 0, maxHP: 1, attack: 1, defense: 1, speed: 1, spAttack: 1, spDefense: 1,
  moves: ["MOVE_NONE", "MOVE_NONE", "MOVE_NONE", "MOVE_NONE"], pp: [0, 0, 0, 0], ability: "ABILITY_NONE",
  item: "ITEM_NONE", type1: "Normal", type2: "Normal", type3: "Mystery", statStages: [6, 6, 6, 6, 6, 6, 6, 6],
  status1: 0, status2: 0, gender: "N", friendship: 0, personality: 0,
  ivs: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
};

function weatherBits(w: WeatherKind, src: WeatherSource): number {
  const pick = (temp: number, perm: number, primal: number) => (src === "move" ? temp : src === "ability" ? perm : primal);
  switch (w) {
    case "rain": return pick(C.WEATHER_RAIN_TEMPORARY, C.WEATHER_RAIN_PERMANENT, C.WEATHER_RAIN_PRIMAL);
    case "sun": return pick(C.WEATHER_SUN_TEMPORARY, C.WEATHER_SUN_PERMANENT, C.WEATHER_SUN_PRIMAL);
    case "sand": return src === "move" ? C.WEATHER_SANDSTORM_TEMPORARY : C.WEATHER_SANDSTORM_PERMANENT;
    case "hail": return src === "move" ? C.WEATHER_HAIL_TEMPORARY : C.WEATHER_HAIL_PERMANENT;
    case "strongWinds": return C.WEATHER_STRONG_WINDS;
    default: return 0;
  }
}

function sideBits(s: ScenarioSide["side"]): number {
  let b = 0;
  if (s.reflect) b |= C.SIDE_STATUS_REFLECT;
  if (s.lightScreen) b |= C.SIDE_STATUS_LIGHTSCREEN;
  if (s.auroraVeil) b |= C.SIDE_STATUS_AURORA_VEIL;
  if (s.tailwind) b |= C.SIDE_STATUS_TAILWIND;
  if (s.luckyChant) b |= C.SIDE_STATUS_LUCKY_CHANT;
  if (s.safeguard) b |= C.SIDE_STATUS_SAFEGUARD;
  if (s.mist) b |= C.SIDE_STATUS_MIST;
  if (s.spikes) b |= C.SIDE_STATUS_SPIKES;
  if (s.toxicSpikes) b |= C.SIDE_STATUS_TOXIC_SPIKES;
  if (s.stealthRock) b |= C.SIDE_STATUS_STEALTH_ROCK;
  if (s.stickyWeb) b |= C.SIDE_STATUS_STICKY_WEB;
  return b;
}

function sideTimer(s: ScenarioSide["side"]) {
  const t = emptySideTimer();
  if (s.reflect) t.reflectTimer = 5;
  if (s.lightScreen) t.lightscreenTimer = 5;
  if (s.auroraVeil) t.auroraVeilTimer = 5;
  if (s.tailwind) t.tailwindTimer = 4;
  if (s.luckyChant) t.luckyChantTimer = 5;
  if (s.safeguard) t.safeguardTimer = 5;
  if (s.mist) t.mistTimer = 5;
  t.spikesAmount = s.spikes ?? 0;
  t.toxicSpikesAmount = s.toxicSpikes ?? 0;
  t.stealthRockAmount = s.stealthRock ? 1 : 0;
  t.stickyWebAmount = s.stickyWeb ? 1 : 0;
  return t;
}

/** The trainer's AI flags as the game sets them (BattleAI_SetupFlags). */
export function trainerAiFlags(trainer: string, doubles: boolean): number {
  const t = trainers[trainer];
  let f = 0;
  for (const name of t?.aiFlags ?? []) f |= (C as Record<string, number>)[name] ?? 0;
  if (doubles || t?.double) f |= C.AI_FLAG_DOUBLE_BATTLE;
  return f >>> 0;
}

/** A fresh state for one AI run. */
export function buildState(sc: Scenario): BattleState {
  const playerParty = sc.player.party.map(toParty);
  const enemyParty = sc.enemy.party.map(toParty);
  const count = sc.doubles ? 4 : 2;
  const battleMons: BattleMon[] = [];
  const partyIdx = [0, 0, 0, 0];
  let absent = 0;
  for (let b = 0; b < 4; b++) {
    const side = b & 1 ? sc.enemy : sc.player;
    const party = b & 1 ? enemyParty : playerParty;
    const slot = b >> 1;
    const idx = side.active[slot];
    if (b >= count || idx === undefined || !party[idx]) {
      battleMons.push({ ...EMPTY_MON });
      if (b < count) absent |= 1 << b;
      continue;
    }
    partyIdx[b] = idx;
    battleMons.push(toBattleMon(party[idx], side.party[idx]));
  }

  const history = emptyHistory();
  sc.knowledge.forEach((k, slot) => {
    const b = slot * 2; // player battlers 0 and 2
    if (b >= count) return;
    const mon = battleMons[b];
    if (k.abilityKnown) history.abilities[b] = mon.ability;
    if (k.itemKnown) history.itemEffects[b] = ItemId_GetHoldEffect(mon.item);
    k.seenMoves.slice(0, 4).forEach((m, i) => (history.usedMoves[b][i] = m));
  });
  const trainerItems = (trainers[sc.enemy.trainer]?.items ?? []).filter((i) => i && i !== "ITEM_NONE");
  history.trainerItems = trainerItems;
  history.itemsNo = trainerItems.length;

  const turnsOut = sc.turnsOut ?? [1, 1, 1, 1];
  const disableStructs = [0, 1, 2, 3].map((b) => {
    const d = emptyDisable();
    d.isFirstTurn = turnsOut[b] === 0 ? 2 : 0;
    const enc = sc.encored?.[b];
    if (enc) {
      const side = b % 2 === 0 ? sc.player : sc.enemy;
      const mon = side.party[side.active[b >> 1]];
      const pos = mon ? mon.moves.indexOf(enc) : -1;
      if (pos >= 0) { d.encoredMove = enc; d.encoredMovePos = pos; d.encoreTimer = 3; }
    }
    // Disable / Cursed Body last 4 turns; the AI only reads whether a move is disabled, not how long for.
    const dis = sc.disabled?.[b];
    if (dis) { d.disabledMove = dis; d.disableTimer = 4; }
    return d;
  });

  let fieldStatuses = 0;
  const terrainBit = { none: 0, electric: C.STATUS_FIELD_ELECTRIC_TERRAIN, grassy: C.STATUS_FIELD_GRASSY_TERRAIN,
    misty: C.STATUS_FIELD_MISTY_TERRAIN, psychic: C.STATUS_FIELD_PSYCHIC_TERRAIN }[sc.terrain];
  fieldStatuses |= terrainBit;
  if (sc.trickRoom) fieldStatuses |= C.STATUS_FIELD_TRICK_ROOM;
  if (sc.gravity) fieldStatuses |= C.STATUS_FIELD_GRAVITY;

  const lastMoves = sc.lastMoves ?? ["MOVE_NONE", "MOVE_NONE", "MOVE_NONE", "MOVE_NONE"];
  return {
    battleMons, battlersCount: count, absentBattlerFlags: absent,
    battleTypeFlags: C.BATTLE_TYPE_TRAINER | (sc.doubles ? C.BATTLE_TYPE_DOUBLE : 0) | (sc.enemy.trainerB ? C.BATTLE_TYPE_TWO_OPPONENTS : 0),
    battleTurnCounter: sc.battleTurn ?? 1,
    statuses3: [0, 0, 0, 0], statuses4: [0, 0, 0, 0], disableStructs,
    protectStructs: [0, 1, 2, 3].map(emptyProtect),
    sideStatuses: [sideBits(sc.player.side), sideBits(sc.enemy.side)],
    sideTimers: [sideTimer(sc.player.side), sideTimer(sc.enemy.side)],
    fieldStatuses,
    inverseBattle: !!sc.inverse,
    fieldTimers: { mudSportTimer: 0, waterSportTimer: 0, wonderRoomTimer: 0, magicRoomTimer: 0,
      trickRoomTimer: sc.trickRoom ? 5 : 0, terrainTimer: sc.terrain !== "none" ? 5 : 0,
      gravityTimer: sc.gravity ? 5 : 0, fairyLockTimer: 0 },
    battleWeather: weatherBits(sc.weather, sc.weatherSource),
    wishFutureKnock: { futureSightCounter: [0, 0, 0, 0], wishCounter: [0, 0, 0, 0],
      weatherDuration: sc.weather !== "none" && sc.weatherSource === "move" ? 5 : 0, knockedOffMons: [0, 0] },
    lastMoves: [...lastMoves], lastLandedMoves: [...(sc.lastLanded ?? ["MOVE_NONE", "MOVE_NONE", "MOVE_NONE", "MOVE_NONE"])],
    lastHitBy: [...(sc.lastHitBy ?? [0xff, 0xff, 0xff, 0xff])],
    lastResultingMoves: [...lastMoves], chosenMoveByBattler: ["MOVE_NONE", "MOVE_NONE", "MOVE_NONE", "MOVE_NONE"],
    lockedMoves: ["MOVE_NONE", "MOVE_NONE", "MOVE_NONE", "MOVE_NONE"], battlerPartyIndexes: partyIdx,
    playerParty, enemyParty, resourceFlags: [0, 0, 0, 0], battleStruct: emptyBattleStruct(), history,
    // Two opponents: both trainers' flags together (BattleAI_SetupFlags), and doubles behaviour.
    ai: emptyAiThinking((trainerAiFlags(sc.enemy.trainer, sc.doubles || !!sc.enemy.trainerB) | (sc.enemy.trainerB ? trainerAiFlags(sc.enemy.trainerB, true) : 0)) >>> 0),
    trainerA: sc.enemy.trainer, trainerB: sc.enemy.trainerB ?? "", battlerAttacker: 1, battlerTarget: 0, activeBattler: 1, battlerAI: 1,
    currentMove: "MOVE_NONE", moveResultFlags: 0, rng: new Rng(),
  };
}
