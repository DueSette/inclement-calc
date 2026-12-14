// battle_ai_switch_items.c: whether the AI switches out or uses a trainer item before choosing a move, and
// which party member it sends in.
//
// In the game AI_TrySwitchOrUseItem runs first each turn and emits a battle action
// (BtlController_EmitTwoReturnValues(1, B_ACTION_SWITCH / B_ACTION_USE_ITEM / B_ACTION_USE_MOVE, ...)).
// Here it returns that action instead (SwitchOrItemAction). The helpers that emit B_ACTION_SWITCH in the C just
// record the choice in G.battleStruct.AI_monToSwitchIntoId like the game and return true.
//
// The active battler is G.activeBattler (gActiveBattler). Every Random() is a G.rng choice, in the C's order.

import {
  CalcPartyMonTypeEffectivenessMultiplier, GetBattlerAbility, GetBattlerHoldEffect, GetItemEffectParamOffset, gItemEffectTable,
  GetMonAbility, GetStealthHazardDamage, GetTypeModifier, IS_BATTLER_OF_TYPE, IsAbilityPreventingEscape,
} from "./bridge.ts";
import { gBaseStats, gBattleMoves } from "./data.ts";
import { modProb } from "./rng.ts";
import {
  BATTLE_OPPOSITE, BATTLE_PARTNER, B_SIDE_PLAYER, C, DEFAULT_STAT_STAGE, G, GetBattlerSide, MAX_MON_MOVES,
  PARTY_SIZE, STAT_ATK, STAT_SPATK, gBitTable, idiv, toU8, type PartyMon,
} from "./state.ts";
import {
  AI_CalcPartyMonDamage, AI_GetAbility, AI_GetTypeEffectiveness, GetMovesArray, IsTruantMonVulnerable,
} from "./util.ts";

/** What AI_TrySwitchOrUseItem decided (the action the game emits). "none" = B_ACTION_USE_MOVE: go pick a move. */
export type SwitchOrItemAction =
  | { action: "switch"; partyIndex: number }
  | { action: "item"; item: string }
  | { action: "none" };

const UQ_4_12 = (x: number) => Math.round(x * 4096);
/** NUM_BATTLE_STATS is NUM_STATS + 2 in the game (constants.json reads the macro wrong). */
const NUM_BATTLE_STATS = 8;
const AI_MOVE_HISTORY_COUNT = 3;
const MAX_TRAINER_ITEMS = 4;
const BIT_FLANK = 2;
const BIT_SIDE = 1;
/** gLastLandedMoves value 0xFFFF. */
const MOVE_UNAVAILABLE = "MOVE_UNAVAILABLE";
/** u32 multiply with wrap-around, as the C's u32 *= u16. */
const mulU32 = (a: number, b: number) => Math.imul(a, b) >>> 0;

// ---------- Party access (a slot past the array is empty) ----------

const partyFor = (battler: number) => (GetBattlerSide(battler) === B_SIDE_PLAYER ? G.playerParty : G.enemyParty);
const monHp = (party: PartyMon[], i: number) => (i < party.length ? party[i].hp : 0);
const monSpecies = (party: PartyMon[], i: number) => (i < party.length ? party[i].species : "SPECIES_NONE");
/** MON_DATA_SPECIES2: eggs read as SPECIES_EGG. */
const monSpecies2 = (party: PartyMon[], i: number) =>
  i < party.length ? (party[i].isEgg ? "SPECIES_EGG" : party[i].species) : "SPECIES_NONE";
const monMove = (party: PartyMon[], i: number, j: number) =>
  i < party.length ? party[i].moves[j] ?? "MOVE_NONE" : "MOVE_NONE";
/** gBaseStats[species].abilities[abilityNum] */
const baseAbility = (party: PartyMon[], i: number) =>
  gBaseStats(monSpecies(party, i)).abilities[party[i].abilityNum] ?? "ABILITY_NONE";

/** Records the switch-in like the C's `*(gBattleStruct->AI_monToSwitchIntoId + gActiveBattler) = id` + emit. */
function setAiSwitch(id: number): true {
  G.battleStruct.AI_monToSwitchIntoId[G.activeBattler] = id;
  return true;
}

/** The two battlers on the active battler's side (battlerIn1, battlerIn2), skipping an absent partner. */
function battlersIn(): [number, number] {
  const a = G.activeBattler;
  if (G.battleTypeFlags & C.BATTLE_TYPE_DOUBLE) {
    const partner = BATTLE_PARTNER(a);
    return [a, G.absentBattlerFlags & gBitTable(partner) ? a : partner];
  }
  return [a, a];
}

/**
 * GetAIPartyIndexes. The C returns through out-pointers; here it returns [firstId, lastId] (lastId exclusive).
 */
export function GetAIPartyIndexes(battlerId: number): [number, number] {
  // BATTLE_TWO_VS_ONE_OPPONENT: in-game partner and no second opponent (gTrainerBattleOpponent_B == 0xFFFF,
  // an empty G.trainerB here).
  const twoVsOne = (G.battleTypeFlags & C.BATTLE_TYPE_INGAME_PARTNER) !== 0 && G.trainerB === "";
  if (twoVsOne && (battlerId & BIT_SIDE) === 1) return [0, 6];
  if (G.battleTypeFlags & (C.BATTLE_TYPE_TWO_OPPONENTS | C.BATTLE_TYPE_INGAME_PARTNER | C.BATTLE_TYPE_TOWER_LINK_MULTI)) {
    return (battlerId & BIT_FLANK) === 0 ? [0, 3] : [3, 6];
  }
  return [0, 6];
}

// ---------- The switch checks ----------

/** Set by the move choice when every move scored badly (AI_CHOICE_SWITCH). */
function ShouldSwitchIfAllBadMoves(): boolean {
  if (G.ai.switchMon) {
    G.ai.switchMon = false;
    return setAiSwitch(PARTY_SIZE);
  }
  return false;
}

/** Perish count about to hit 0. */
function ShouldSwitchIfPerishSong(): boolean {
  const a = G.activeBattler;
  if (G.statuses3[a] & C.STATUS3_PERISH_SONG && G.disableStructs[a].perishSongTimer === 0)
    return setAiSwitch(PARTY_SIZE);
  return false;
}

/** Singles vs Wonder Guard with no super-effective move: switch to a mon that has one (2/3 per move found). */
function ShouldSwitchIfWonderGuard(): boolean {
  const a = G.activeBattler;
  if (G.battleTypeFlags & C.BATTLE_TYPE_DOUBLE) return false;

  const opposingBattler = BATTLE_OPPOSITE(a);
  if (GetBattlerAbility(opposingBattler) !== "ABILITY_WONDER_GUARD") return false;

  for (let i = 0; i < MAX_MON_MOVES; i++) {
    const move = G.battleMons[a].moves[i];
    if (move !== "MOVE_NONE" && AI_GetTypeEffectiveness(move, a, opposingBattler) >= UQ_4_12(2.0)) return false;
  }

  const [firstId, lastId] = GetAIPartyIndexes(a);
  const party = partyFor(a);
  for (let i = firstId; i < lastId; i++) {
    if (monHp(party, i) === 0) continue;
    if (monSpecies2(party, i) === "SPECIES_NONE") continue;
    if (monSpecies2(party, i) === "SPECIES_EGG") continue;
    if (i === G.battlerPartyIndexes[a]) continue;
    for (let j = 0; j < MAX_MON_MOVES; j++) {
      const move = monMove(party, i, j);
      // Quirk: the party mon's moves are rated as if the active battler used them.
      if (move !== "MOVE_NONE" && AI_GetTypeEffectiveness(move, a, opposingBattler) >= UQ_4_12(2.0)
        && G.rng.below(3, 2))
        return setAiSwitch(i);
    }
  }
  return false;
}

/** The foe's last move that hit us can be absorbed by a party mon's ability: 50% per candidate. */
function FindMonThatAbsorbsOpponentsMove(): boolean {
  const a = G.activeBattler;
  if (HasSuperEffectiveMoveAgainstOpponents(true) && !G.rng.below(3, 1)) return false; // Random() % 3 != 0
  const landed = G.lastLandedMoves[a];
  if (landed === "MOVE_NONE") return false;
  if (landed === MOVE_UNAVAILABLE) return false;
  if (gBattleMoves(landed).power === 0) return false;

  const [battlerIn1, battlerIn2] = battlersIn();

  let absorbing: string[];
  const t = gBattleMoves(landed).type;
  if (t === "Fire") absorbing = ["ABILITY_FLASH_FIRE"];
  else if (t === "Water") absorbing = ["ABILITY_WATER_ABSORB", "ABILITY_STORM_DRAIN", "ABILITY_DRY_SKIN"];
  else if (t === "Electric") absorbing = ["ABILITY_VOLT_ABSORB", "ABILITY_MOTOR_DRIVE", "ABILITY_LIGHTNING_ROD"];
  else if (t === "Grass") absorbing = ["ABILITY_SAP_SIPPER"];
  else return false;

  if (absorbing.includes(G.battleMons[a].ability)) return false;

  const [firstId, lastId] = GetAIPartyIndexes(a);
  const party = partyFor(a);
  for (let i = firstId; i < lastId; i++) {
    if (monHp(party, i) === 0) continue;
    if (monSpecies2(party, i) === "SPECIES_NONE") continue;
    if (monSpecies2(party, i) === "SPECIES_EGG") continue;
    if (i === G.battlerPartyIndexes[battlerIn1]) continue;
    if (i === G.battlerPartyIndexes[battlerIn2]) continue;
    if (i === G.battleStruct.monToSwitchIntoId[battlerIn1]) continue;
    if (i === G.battleStruct.monToSwitchIntoId[battlerIn2]) continue;

    const monAbility = baseAbility(party, i);
    for (const ab of absorbing) {
      if (ab === monAbility && G.rng.below(2, 1)) return setAiSwitch(i); // Random() & 1
    }
  }
  return false;
}

/** Asleep with Natural Cure: switch out (often) to cure it. */
function ShouldSwitchIfNaturalCure(): boolean {
  const a = G.activeBattler;
  if (!(G.battleMons[a].status1 & C.STATUS1_SLEEP)) return false;
  if (AI_GetAbility(a) !== "ABILITY_NATURAL_CURE") return false;

  const landed = G.lastLandedMoves[a];
  // Quirk: if nothing landed and the first coin fails, the else-if still reads that empty move's power (0),
  // so it flips a second coin: 75% overall.
  if ((landed === "MOVE_NONE" || landed === MOVE_UNAVAILABLE) && G.rng.below(2, 1)) return setAiSwitch(PARTY_SIZE);
  else if (gBattleMoves(landed).power === 0 && G.rng.below(2, 1)) return setAiSwitch(PARTY_SIZE);

  if (FindMonWithFlagsAndSuperEffective(C.MOVE_RESULT_DOESNT_AFFECT_FOE, 1)) return true;
  if (FindMonWithFlagsAndSuperEffective(C.MOVE_RESULT_NOT_VERY_EFFECTIVE, 1)) return true;

  if (G.rng.below(2, 1)) return setAiSwitch(PARTY_SIZE);
  return false;
}

/** Locked by Encore. */
function ShouldSwitchIfEncored(): boolean {
  const a = G.activeBattler;
  if (G.disableStructs[a].encoredMove === "MOVE_NONE") return false;

  if (FindMonWithFlagsAndSuperEffective(C.MOVE_RESULT_DOESNT_AFFECT_FOE, 1)) return true;
  if (FindMonWithFlagsAndSuperEffective(C.MOVE_RESULT_NOT_VERY_EFFECTIVE, 1)) return true;

  if (G.rng.below(2, 1)) return setAiSwitch(PARTY_SIZE);
  return false;
}

/**
 * Whether the active mon has a super-effective move on a foe. With noRng each such move counts; otherwise each
 * counts with 90% (Random() % 10 != 0), so a 10% roll per move can still say "no".
 */
function HasSuperEffectiveMoveAgainstOpponents(noRng: boolean): boolean {
  const a = G.activeBattler;
  const opposingPosition = BATTLE_OPPOSITE(a);
  let opposingBattler = opposingPosition;

  if (!(G.absentBattlerFlags & gBitTable(opposingBattler))) {
    for (let i = 0; i < MAX_MON_MOVES; i++) {
      const move = G.battleMons[a].moves[i];
      if (move === "MOVE_NONE") continue;
      if (AI_GetTypeEffectiveness(move, a, opposingBattler) >= UQ_4_12(2.0)) {
        if (noRng) return true;
        if (!G.rng.below(10, 1)) return true;
      }
    }
  }
  if (!(G.battleTypeFlags & C.BATTLE_TYPE_DOUBLE)) return false;

  opposingBattler = BATTLE_PARTNER(opposingPosition);
  if (!(G.absentBattlerFlags & gBitTable(opposingBattler))) {
    for (let i = 0; i < MAX_MON_MOVES; i++) {
      const move = G.battleMons[a].moves[i];
      if (move === "MOVE_NONE") continue;
      if (AI_GetTypeEffectiveness(move, a, opposingBattler) >= UQ_4_12(2.0)) {
        if (noRng) return true;
        if (!G.rng.below(10, 1)) return true;
      }
    }
  }
  return false;
}

/** More than +3 stat stages in total: stay in. */
function AreStatsRaised(): boolean {
  let buffedStatsValue = 0; // u8
  const stages = G.battleMons[G.activeBattler].statStages;
  for (let i = 0; i < NUM_BATTLE_STATS; i++) {
    if (stages[i] > DEFAULT_STAT_STAGE) buffedStatsValue = toU8(buffedStatsValue + stages[i] - DEFAULT_STAT_STAGE);
  }
  return buffedStatsValue > 3;
}

/** Inclement: main attacking stat at -2 or lower: switch (to a good matchup if there is one, else any). */
function AreAttackingStatsLowered(): boolean {
  const m = G.battleMons[G.activeBattler];
  // Physical attacker not below -1: stay.
  if (m.statStages[STAT_ATK] > DEFAULT_STAT_STAGE - 2) {
    if (m.attack >= m.spAttack) return false;
  }
  // Special attacker not below -1: stay.
  if (m.statStages[STAT_SPATK] > DEFAULT_STAT_STAGE - 2) {
    if (m.spAttack >= m.attack) return false;
  }

  if (FindMonWithFlagsAndSuperEffective(C.MOVE_RESULT_DOESNT_AFFECT_FOE, 1)) return true;
  if (FindMonWithFlagsAndSuperEffective(C.MOVE_RESULT_NOT_VERY_EFFECTIVE, 1)) return true;

  return setAiSwitch(PARTY_SIZE);
}

/**
 * Looks for a party mon that the foe's last landed move would hit with `flags` (no effect / not very effective)
 * and that has a super-effective move on the foe; each such move passes with Random() % moduloPercent == 0.
 */
function FindMonWithFlagsAndSuperEffective(flags: number, moduloPercent: number): boolean {
  const a = G.activeBattler;
  const landed = G.lastLandedMoves[a];
  if (landed === "MOVE_NONE") return false;
  if (landed === MOVE_UNAVAILABLE) return false;
  if (G.lastHitBy[a] === 0xff) return false;
  if (gBattleMoves(landed).power === 0) return false;

  const ins = battlersIn();
  let battlerIn1 = ins[0];
  const battlerIn2 = ins[1];

  const [firstId, lastId] = GetAIPartyIndexes(a);
  const party = partyFor(a);
  for (let i = firstId; i < lastId; i++) {
    if (monHp(party, i) === 0) continue;
    if (monSpecies2(party, i) === "SPECIES_NONE") continue;
    if (monSpecies2(party, i) === "SPECIES_EGG") continue;
    if (i === G.battlerPartyIndexes[battlerIn1]) continue;
    if (i === G.battlerPartyIndexes[battlerIn2]) continue;
    if (i === G.battleStruct.monToSwitchIntoId[battlerIn1]) continue;
    if (i === G.battleStruct.monToSwitchIntoId[battlerIn2]) continue;

    const species = monSpecies(party, i);
    const monAbility = baseAbility(party, i);

    // Sets G.moveResultFlags for how the landed move would hit this party mon.
    CalcPartyMonTypeEffectivenessMultiplier(landed, species, monAbility);
    if (G.moveResultFlags & flags) {
      // Quirk: battlerIn1 is reused for the foe here, so for the later party slots the "already on the field"
      // checks above compare against the foe's party index instead of ours (in doubles the active mon's own
      // slot is then no longer skipped).
      battlerIn1 = G.lastHitBy[a];
      for (let j = 0; j < MAX_MON_MOVES; j++) {
        const move = monMove(party, i, j);
        if (move === "MOVE_NONE") continue;
        // Quirk: the party mon's move is rated as if the active battler used it.
        if (AI_GetTypeEffectiveness(move, a, battlerIn1) >= UQ_4_12(2.0) && G.rng.below(moduloPercent, 1))
          return setAiSwitch(i);
      }
    }
  }
  return false;
}

/** Inclement: don't switch a mon out if it would die to hazards coming back, or is below 1/8 HP. */
function IsMonHealthyEnoughToSwitch(): boolean {
  const m = G.battleMons[G.activeBattler];
  let battlerHp = m.hp;
  if (m.ability === "ABILITY_REGENERATOR") battlerHp = Math.floor((battlerHp * 130) / 100);
  if (CalculateHazardDamage() > battlerHp) return false;
  if (battlerHp < Math.floor(m.maxHP / 8)) return false;
  return true;
}

/** Inclement: Spikes + Stealth Rock damage the active mon would take switching back in. */
function CalculateHazardDamage(): number {
  const a = G.activeBattler;
  const m = G.battleMons[a];
  const side = GetBattlerSide(a);
  let spikesDmg = 0;
  let stealthHazardDmg = 0;
  const holdEffect = GetBattlerHoldEffect(a, true);

  // Quirk: reads the raw ability (not GetBattlerAbility), and ignores Gravity / Iron Ball for Spikes.
  if (m.ability === "ABILITY_MAGIC_GUARD" || holdEffect === "HOLD_EFFECT_HEAVY_DUTY_BOOTS") return 0;

  if (G.sideTimers[side].spikesAmount > 0
    && m.ability !== "ABILITY_LEVITATE"
    && holdEffect !== "HOLD_EFFECT_AIR_BALLOON"
    && !IS_BATTLER_OF_TYPE(a, "Flying")) {
    spikesDmg = (5 - G.sideTimers[side].spikesAmount) * 2;
    spikesDmg = Math.floor(m.maxHP / spikesDmg);
  }

  if (G.sideStatuses[side] & C.SIDE_STATUS_STEALTH_ROCK)
    stealthHazardDmg = GetStealthHazardDamage(gBattleMoves("MOVE_STEALTH_ROCK").type, a);

  return (spikesDmg + stealthHazardDmg) >>> 0;
}

/**
 * Inclement: guesses the type of the foe's next attack (its STAB types, or a known move that hits harder).
 * Quirk: the defending types come from the active battler's base species, and type1 is used twice
 * (defType2 is never multiplied in).
 */
function PredictFoesMoveType(opposingBattler: number): string {
  const species = G.battleMons[G.activeBattler].species;
  // TODO(port): typeDmg1 and typeDmg2 are uninitialised in the C (undefined behaviour); they start at 1 here, so
  // they are plain products of the type modifiers like typeDmg3.
  let typeDmg1 = 1;
  let typeDmg2 = 1;
  let bestTypeDmg = UQ_4_12(1.0);
  const moves = GetMovesArray(opposingBattler);

  const defType1 = gBaseStats(species).type1;
  const defType2 = gBaseStats(species).type2;
  let atkType1 = G.battleMons[opposingBattler].type1;
  const atkType2 = G.battleMons[opposingBattler].type2;
  let predictedType = atkType1;

  typeDmg1 = mulU32(typeDmg1, GetTypeModifier(atkType1, defType1));
  if (defType1 !== defType2) typeDmg1 = mulU32(typeDmg1, GetTypeModifier(atkType1, defType1));

  if (atkType1 !== atkType2) {
    typeDmg2 = mulU32(typeDmg2, GetTypeModifier(atkType2, defType1));
    if (defType1 !== defType2) typeDmg2 = mulU32(typeDmg2, GetTypeModifier(atkType2, defType1));
    if (typeDmg2 > typeDmg1) {
      bestTypeDmg = typeDmg2;
      predictedType = atkType2;
    }
    // Quirk: when the second type is not better, bestTypeDmg stays at 1.0 instead of typeDmg1.
  } else {
    bestTypeDmg = typeDmg1;
    predictedType = atkType1;
  }

  // Known moves that hit harder than the STAB guess (only the first 3 move slots are looked at).
  for (let i = 0; i < AI_MOVE_HISTORY_COUNT; i++) {
    const mv = moves[i] ?? "MOVE_NONE";
    if (mv !== "MOVE_NONE" && gBattleMoves(mv).split !== "SPLIT_STATUS") {
      atkType1 = gBattleMoves(mv).type;
      let typeDmg3 = GetTypeModifier(atkType1, defType1);
      if (defType1 !== defType2) typeDmg3 = mulU32(typeDmg3, GetTypeModifier(atkType1, defType1));
      if (typeDmg3 > bestTypeDmg) {
        bestTypeDmg = typeDmg3;
        predictedType = atkType1;
      }
    }
  }
  return predictedType;
}

/** ShouldSwitch: whether the AI switches this turn. May write G.battleStruct.AI_monToSwitchIntoId. */
export function ShouldSwitch(): boolean {
  const a = G.activeBattler;
  if (G.battleMons[a].status2 & (C.STATUS2_WRAPPED | C.STATUS2_ESCAPE_PREVENTION)) return false;
  if (G.statuses3[a] & C.STATUS3_ROOTED) return false;
  if (IsAbilityPreventingEscape(a)) return false;
  if (G.battleTypeFlags & C.BATTLE_TYPE_ARENA) return false; // Not modelled: Battle Arena

  const [battlerIn1, battlerIn2] = battlersIn();
  const [firstId, lastId] = GetAIPartyIndexes(a);
  const party = partyFor(a);
  let availableToSwitch = 0;
  for (let i = firstId; i < lastId; i++) {
    if (monHp(party, i) === 0) continue;
    if (monSpecies2(party, i) === "SPECIES_NONE") continue;
    if (monSpecies2(party, i) === "SPECIES_EGG") continue;
    if (i === G.battlerPartyIndexes[battlerIn1]) continue;
    if (i === G.battlerPartyIndexes[battlerIn2]) continue;
    if (i === G.battleStruct.monToSwitchIntoId[battlerIn1]) continue;
    if (i === G.battleStruct.monToSwitchIntoId[battlerIn2]) continue;
    availableToSwitch++;
  }

  if (availableToSwitch === 0) return false;
  if (ShouldSwitchIfAllBadMoves()) return true;
  if (ShouldSwitchIfPerishSong()) return true;
  if (FindMonThatAbsorbsOpponentsMove()) return true;
  if (!IsMonHealthyEnoughToSwitch()) return false;
  if (ShouldSwitchIfEncored()) return true;
  if (ShouldSwitchIfWonderGuard()) return true;
  if (ShouldSwitchIfNaturalCure()) return true;
  if (HasSuperEffectiveMoveAgainstOpponents(false)) return false;
  if (AreStatsRaised()) return false;
  if (AreAttackingStatsLowered()) return true;
  if (FindMonWithFlagsAndSuperEffective(C.MOVE_RESULT_DOESNT_AFFECT_FOE, 2)
    || FindMonWithFlagsAndSuperEffective(C.MOVE_RESULT_NOT_VERY_EFFECTIVE, 3))
    return true;
  return false;
}

/**
 * AI_TrySwitchOrUseItem: the action the AI takes before choosing a move. In trainer battles it switches if
 * ShouldSwitch says so (G.battleStruct.monToSwitchIntoId is set like the game), else uses a trainer item if
 * ShouldUseItem says so; otherwise "none" (B_ACTION_USE_MOVE).
 */
export function AI_TrySwitchOrUseItem(): SwitchOrItemAction {
  const a = G.activeBattler;
  const party = partyFor(a);
  const bs = G.battleStruct;

  if (G.battleTypeFlags & C.BATTLE_TYPE_TRAINER) {
    if (ShouldSwitch()) {
      if (bs.AI_monToSwitchIntoId[a] === PARTY_SIZE) {
        let monToSwitchId = GetMostSuitableMonToSwitchInto();
        if (monToSwitchId === PARTY_SIZE) {
          // No good pick: the first slot that is alive and not on the field / already chosen.
          const battlerIn1 = a;
          const battlerIn2 = G.battleTypeFlags & C.BATTLE_TYPE_DOUBLE ? a ^ BIT_FLANK : a;
          const [firstId, lastId] = GetAIPartyIndexes(a);
          for (monToSwitchId = firstId; monToSwitchId < lastId; monToSwitchId++) {
            if (monHp(party, monToSwitchId) === 0) continue;
            if (monToSwitchId === G.battlerPartyIndexes[battlerIn1]) continue;
            if (monToSwitchId === G.battlerPartyIndexes[battlerIn2]) continue;
            if (monToSwitchId === bs.monToSwitchIntoId[battlerIn1]) continue;
            if (monToSwitchId === bs.monToSwitchIntoId[battlerIn2]) continue;
            break;
          }
          // Quirk: if nothing qualifies the index ends at lastId (no valid slot); ShouldSwitch's count of
          // available mons normally prevents that.
        }
        bs.AI_monToSwitchIntoId[a] = monToSwitchId;
      }
      bs.monToSwitchIntoId[a] = bs.AI_monToSwitchIntoId[a];
      return { action: "switch", partyIndex: bs.AI_monToSwitchIntoId[a] };
    } else if (ShouldUseItem()) {
      return { action: "item", item: bs.chosenItem[idiv(a, 2) * 2] };
    }
  }
  return { action: "none" };
}

// ---------- Picking the switch-in ----------

/** With 2 usable mons (or 1/3 of the time with more), pick a random Baton Passer if there is one. */
function GetBestMonBatonPass(party: PartyMon[], firstId: number, lastId: number, invalidMons: number,
  aliveCount: number): number {
  let bits = 0;
  for (let i = firstId; i < lastId; i++) {
    if (invalidMons & gBitTable(i)) continue;
    for (let j = 0; j < MAX_MON_MOVES; j++) {
      if (monMove(party, i, j) === "MOVE_BATON_PASS") {
        bits |= gBitTable(i);
        break;
      }
    }
  }

  // The Random() % 3 roll happens whenever aliveCount > 2, even with no Baton Passer.
  if ((aliveCount === 2 || (aliveCount > 2 && G.rng.below(3, 1))) && bits) {
    // The C redraws Random() % (lastId - firstId) until it lands on a Baton Passer; that is one choice whose
    // odds are each slot's Random() % n odds, renormalised over the Baton Passers.
    const n = lastId - firstId;
    const weights = Array.from({ length: n }, (_, k) => (bits & gBitTable(k + firstId) ? modProb(n, k) : 0));
    const total = weights.reduce((s, w) => s + w, 0);
    return G.rng.choose(weights.map((w) => w / total)) + firstId;
  }
  return PARTY_SIZE;
}

/**
 * Inclement: a mon whose typing suits the predicted foe attack and that has a super-effective move.
 * Quirks (all ported as the C does them):
 *  - typeDmg is UQ_4_12(1.0) times raw UQ_4_12 modifiers in a u32, so for dual-typed mons it overflows to 0
 *    and they are never picked; for single-typed mons it is 2^23 (resisted), 2^24 (neutral), 2^25 (weak).
 *  - It keeps the mon with the *highest* typeDmg, i.e. the one that takes the most damage.
 *  - If the first pick is the only mon marked in `bits`, it gives up at once.
 */
function GetBestMonDefensive(party: PartyMon[], firstId: number, lastId: number, invalidMons: number,
  opposingBattler: number): number {
  let bits = 0;
  const predictedMoveType = PredictFoesMoveType(opposingBattler);

  for (let guard = 0; bits !== 0x3f; guard++) {
    if (guard > 64) return PARTY_SIZE; // safety net; the C loop always ends before this
    let bestDmg = UQ_4_12(1.0);
    let bestMonId = PARTY_SIZE;
    for (let i = firstId; i < lastId; i++) {
      if (!(gBitTable(i) & invalidMons) && !(gBitTable(i) & bits)) {
        const species = monSpecies(party, i);
        let typeDmg = UQ_4_12(1.0);
        const defType1 = gBaseStats(species).type1;
        const defType2 = gBaseStats(species).type2;
        typeDmg = mulU32(typeDmg, GetTypeModifier(predictedMoveType, defType1));
        if (defType2 !== defType1) typeDmg = mulU32(typeDmg, GetTypeModifier(predictedMoveType, defType2));

        if (bestDmg < typeDmg) {
          bestDmg = typeDmg;
          bestMonId = i;
        }
        if (typeDmg >= UQ_4_12(2.0)) bits |= gBitTable(bestMonId);
      }
    }

    if (bestMonId !== PARTY_SIZE && bits !== gBitTable(bestMonId)) {
      for (let i = 0; i < MAX_MON_MOVES; i++) {
        const move = monMove(party, bestMonId, i);
        // TODO(port): the C passes the uninitialised `chosenSpecies` as the attacking battler id (undefined
        // behaviour); the active battler stands in for it.
        if (move !== "MOVE_NONE" && AI_GetTypeEffectiveness(move, G.activeBattler, opposingBattler) >= UQ_4_12(2.0))
          return bestMonId;
      }
      // (The C has the line that would rule this mon out commented away; bits still grew above.)
    } else {
      bits = 0x3f;
    }
  }
  return PARTY_SIZE;
}

/**
 * Inclement: the mon whose own types hit the foe hardest, if it also has a super-effective move.
 * Quirk: same u32 overflow as GetBestMonDefensive: only a single-typed mon against a single-typed foe gets a
 * non-zero typeDmg, so otherwise this never picks anything.
 */
function GetBestMonOffensive(party: PartyMon[], firstId: number, lastId: number, invalidMons: number,
  opposingBattler: number): number {
  let bits = 0;
  while (bits !== 0x3f) {
    let bestDmg = 0;
    let bestMonId = PARTY_SIZE;
    for (let i = firstId; i < lastId; i++) {
      if (!(gBitTable(i) & invalidMons) && !(gBitTable(i) & bits)) {
        const species = monSpecies(party, i);
        let typeDmg = UQ_4_12(1.0);
        const atkType1 = gBaseStats(species).type1;
        const atkType2 = gBaseStats(species).type2;
        const defType1 = G.battleMons[opposingBattler].type1;
        const defType2 = G.battleMons[opposingBattler].type2;

        typeDmg = mulU32(typeDmg, GetTypeModifier(atkType1, defType1));
        if (atkType2 !== atkType1) typeDmg = mulU32(typeDmg, GetTypeModifier(atkType2, defType1));
        if (defType2 !== defType1) {
          typeDmg = mulU32(typeDmg, GetTypeModifier(atkType1, defType2));
          if (atkType2 !== atkType1) typeDmg = mulU32(typeDmg, GetTypeModifier(atkType2, defType2));
        }
        if (bestDmg < typeDmg) {
          bestDmg = typeDmg;
          bestMonId = i;
        }
      }
    }

    if (bestMonId !== PARTY_SIZE) {
      for (let i = 0; i < MAX_MON_MOVES; i++) {
        const move = monMove(party, bestMonId, i);
        // Quirk: rated as if the active battler used the move.
        if (move !== "MOVE_NONE" && AI_GetTypeEffectiveness(move, G.activeBattler, opposingBattler) >= UQ_4_12(2.0))
          return bestMonId;
      }
      bits |= gBitTable(bestMonId);
    } else {
      bits = 0x3f;
    }
  }
  return PARTY_SIZE;
}

/** The mon with the single most damaging move against the foe (first found wins ties). */
function GetBestMonDmg(party: PartyMon[], firstId: number, lastId: number, invalidMons: number,
  opposingBattler: number): number {
  let bestDmg = 0;
  let bestMonId = PARTY_SIZE;
  G.moveResultFlags = 0;
  for (let i = firstId; i < lastId; i++) {
    if (gBitTable(i) & invalidMons) continue;
    for (let j = 0; j < MAX_MON_MOVES; j++) {
      const move = monMove(party, i, j);
      if (move !== "MOVE_NONE" && gBattleMoves(move).power !== 0) {
        const dmg = AI_CalcPartyMonDamage(move, G.activeBattler, opposingBattler, party[i]);
        if (bestDmg < dmg) {
          bestDmg = dmg;
          bestMonId = i;
        }
      }
    }
  }
  return bestMonId;
}

/**
 * GetMostSuitableMonToSwitchInto: Baton Passer (random), else defensive pick, else offensive pick, else the
 * mon with the most damaging move. PARTY_SIZE (6) = none.
 */
export function GetMostSuitableMonToSwitchInto(): number {
  const a = G.activeBattler;
  const bs = G.battleStruct;
  let opposingBattler: number;
  let battlerIn1: number;
  let battlerIn2: number;
  let aliveCount = 0;
  let invalidMons = 0;

  if (bs.monToSwitchIntoId[a] !== PARTY_SIZE) return bs.monToSwitchIntoId[a];
  if (G.battleTypeFlags & C.BATTLE_TYPE_ARENA) return G.battlerPartyIndexes[a] + 1; // Not modelled: Battle Arena

  if (G.battleTypeFlags & C.BATTLE_TYPE_DOUBLE) {
    battlerIn1 = a;
    const partner = a ^ BIT_FLANK;
    battlerIn2 = G.absentBattlerFlags & gBitTable(partner) ? a : partner;
    opposingBattler = BATTLE_OPPOSITE(battlerIn1);
    if (G.absentBattlerFlags & gBitTable(opposingBattler)) opposingBattler ^= BIT_FLANK;
  } else {
    opposingBattler = a ^ BIT_SIDE;
    battlerIn1 = a;
    battlerIn2 = a;
  }

  const [firstId, lastId] = GetAIPartyIndexes(a);
  const party = partyFor(a);

  for (let i = firstId; i < lastId; i++) {
    if (monSpecies(party, i) === "SPECIES_NONE"
      || monHp(party, i) === 0
      || G.battlerPartyIndexes[battlerIn1] === i
      || G.battlerPartyIndexes[battlerIn2] === i
      || i === bs.monToSwitchIntoId[battlerIn1]
      || i === bs.monToSwitchIntoId[battlerIn2]
      || (GetMonAbility(party[i]) === "ABILITY_TRUANT" && IsTruantMonVulnerable(a, opposingBattler)))
      invalidMons |= gBitTable(i);
    else aliveCount++;
  }

  let bestMonId = GetBestMonBatonPass(party, firstId, lastId, invalidMons, aliveCount);
  if (bestMonId !== PARTY_SIZE) return bestMonId;
  bestMonId = GetBestMonDefensive(party, firstId, lastId, invalidMons, opposingBattler);
  if (bestMonId !== PARTY_SIZE) return bestMonId;
  bestMonId = GetBestMonOffensive(party, firstId, lastId, invalidMons, opposingBattler);
  if (bestMonId !== PARTY_SIZE) return bestMonId;
  bestMonId = GetBestMonDmg(party, firstId, lastId, invalidMons, opposingBattler);
  if (bestMonId !== PARTY_SIZE) return bestMonId;
  return PARTY_SIZE;
}

// ---------- Trainer items ----------

// ITEM*_ masks below are checked against include/constants/item_effects.h. AI_ITEM_* / AI_HEAL_* / AI_X_* come from
// include/battle_ai_switch_items.h (not downloaded): they are only labels inside this file, so their values don't
// change any result. Note: no Inclement trainer carries bag items (every trainer's .items is ITEM_NONE), so in
// practice ShouldUseItem never finds one.
const AI_ITEM_FULL_RESTORE = 1, AI_ITEM_HEAL_HP = 2, AI_ITEM_CURE_CONDITION = 3, AI_ITEM_X_STAT = 4,
  AI_ITEM_GUARD_SPEC = 5, AI_ITEM_NOT_RECOGNIZABLE = 6;
const AI_HEAL_CONFUSION = 0, AI_HEAL_PARALYSIS = 1, AI_HEAL_FREEZE = 2, AI_HEAL_BURN = 3, AI_HEAL_POISON = 4,
  AI_HEAL_SLEEP = 5;
const AI_X_ATTACK = 0, AI_X_DEFEND = 1, AI_X_SPEED = 2, AI_X_SPATK = 3, AI_X_SPDEF = 4, AI_X_ACCURACY = 5,
  AI_DIRE_HIT = 7;
/** Inclement uses the item expansion (items.h is laid out with LAST_BALL_INDEX etc.). */
const ITEM_EXPANSION = true;
const ITEM0_DIRE_HIT = 0x30;
// Item-expansion masks
const ITEM1_X_ATTACK = 0x1, ITEM1_X_DEFENSE = 0x2, ITEM1_X_SPEED = 0x4, ITEM1_X_SPATK = 0x8, ITEM1_X_SPDEF = 0x10,
  ITEM1_X_ACCURACY = 0x20;
// Vanilla masks (unused while ITEM_EXPANSION is set)
const ITEM0_X_ATTACK = 0x0f, ITEM1_X_DEFEND = 0xf0, ITEM1_X_SPEED_V = 0x0f, ITEM2_X_SPATK = 0xf0,
  ITEM2_X_ACCURACY = 0x0f;
const ITEM3_CONFUSION = 0x1, ITEM3_PARALYSIS = 0x2, ITEM3_FREEZE = 0x4, ITEM3_BURN = 0x8, ITEM3_POISON = 0x10,
  ITEM3_SLEEP = 0x20, ITEM3_GUARD_SPEC = 0x80;
const ITEM3_STATUS_ALL = 0x3f;
const ITEM4_HEAL_HP = 0x4;

/** gItemEffectTable[item - ITEM_POTION]: the item's effect bytes, or null when it has none. */
const itemEffectsOf = gItemEffectTable;

/** GetAI_ItemType */
function GetAI_ItemType(itemId: string, itemEffect: number[]): number {
  const e = (k: number) => itemEffect[k] ?? 0;
  if (itemId === "ITEM_FULL_RESTORE") return AI_ITEM_FULL_RESTORE;
  else if (e(4) & ITEM4_HEAL_HP) return AI_ITEM_HEAL_HP;
  else if (e(3) & ITEM3_STATUS_ALL) return AI_ITEM_CURE_CONDITION;
  else if (ITEM_EXPANSION ? (e(0) & ITEM0_DIRE_HIT) || e(1) : e(0) & (ITEM0_DIRE_HIT | ITEM0_X_ATTACK) || e(1) || e(2))
    return AI_ITEM_X_STAT;
  else if (e(3) & ITEM3_GUARD_SPEC) return AI_ITEM_GUARD_SPEC;
  return AI_ITEM_NOT_RECOGNIZABLE;
}

/**
 * ShouldUseItem: walks the trainer's items (G.history.trainerItems). On a yes it stores the item in
 * G.battleStruct.chosenItem and removes it from the trainer's list. No randomness.
 */
export function ShouldUseItem(): boolean {
  const a = G.activeBattler;
  const bs = G.battleStruct;
  const hist = G.history;
  const m = G.battleMons[a];
  const slot = idiv(a, 2);
  let validMons = 0;
  let shouldUse = false;

  if (G.battleTypeFlags & C.BATTLE_TYPE_INGAME_PARTNER && a === C.B_POSITION_PLAYER_RIGHT) return false;
  if (G.statuses3[a] & C.STATUS3_EMBARGO) return false;

  const party = partyFor(a);
  for (let i = 0; i < PARTY_SIZE; i++) {
    if (monHp(party, i) !== 0 && monSpecies2(party, i) !== "SPECIES_NONE" && monSpecies2(party, i) !== "SPECIES_EGG")
      validMons++;
  }

  for (let i = 0; i < MAX_TRAINER_ITEMS; i++) {
    // Later items are kept for when fewer mons are left.
    if (i !== 0 && validMons > (hist.itemsNo - i) + 1) continue;
    const item = hist.trainerItems[i] ?? "ITEM_NONE";
    if (item === "ITEM_NONE") continue;
    const itemEffects = itemEffectsOf(item);
    if (itemEffects === null) continue;
    const eff = (k: number) => itemEffects[k] ?? 0;

    bs.AI_itemType[slot] = GetAI_ItemType(item, itemEffects);

    switch (bs.AI_itemType[slot]) {
      case AI_ITEM_FULL_RESTORE:
        if (m.hp >= idiv(m.maxHP, 4)) break;
        if (m.hp === 0) break;
        shouldUse = true;
        break;
      case AI_ITEM_HEAL_HP: {
        const paramOffset = GetItemEffectParamOffset(item, 4, 4);
        if (paramOffset === 0) break;
        if (m.hp === 0) break;
        if (m.hp < idiv(m.maxHP, 4) || m.maxHP - m.hp > eff(paramOffset)) shouldUse = true;
        break;
      }
      case AI_ITEM_CURE_CONDITION:
        bs.AI_itemFlags[slot] = 0;
        if (eff(3) & ITEM3_SLEEP && m.status1 & C.STATUS1_SLEEP) {
          bs.AI_itemFlags[slot] |= 1 << AI_HEAL_SLEEP;
          shouldUse = true;
        }
        if (eff(3) & ITEM3_POISON && (m.status1 & C.STATUS1_POISON || m.status1 & C.STATUS1_TOXIC_POISON)) {
          bs.AI_itemFlags[slot] |= 1 << AI_HEAL_POISON;
          shouldUse = true;
        }
        if (eff(3) & ITEM3_BURN && m.status1 & C.STATUS1_BURN) {
          bs.AI_itemFlags[slot] |= 1 << AI_HEAL_BURN;
          shouldUse = true;
        }
        if (eff(3) & ITEM3_FREEZE && m.status1 & C.STATUS1_FREEZE) {
          bs.AI_itemFlags[slot] |= 1 << AI_HEAL_FREEZE;
          shouldUse = true;
        }
        if (eff(3) & ITEM3_PARALYSIS && m.status1 & C.STATUS1_PARALYSIS) {
          bs.AI_itemFlags[slot] |= 1 << AI_HEAL_PARALYSIS;
          shouldUse = true;
        }
        if (eff(3) & ITEM3_CONFUSION && m.status2 & C.STATUS2_CONFUSION) {
          bs.AI_itemFlags[slot] |= 1 << AI_HEAL_CONFUSION;
          shouldUse = true;
        }
        break;
      case AI_ITEM_X_STAT:
        bs.AI_itemFlags[slot] = 0;
        if (G.disableStructs[a].isFirstTurn === 0) break; // only on the turn it came in
        if (!ITEM_EXPANSION) {
          if (eff(0) & ITEM0_X_ATTACK) bs.AI_itemFlags[slot] |= 1 << AI_X_ATTACK;
          if (eff(1) & ITEM1_X_DEFEND) bs.AI_itemFlags[slot] |= 1 << AI_X_DEFEND;
          if (eff(1) & ITEM1_X_SPEED_V) bs.AI_itemFlags[slot] |= 1 << AI_X_SPEED;
          if (eff(2) & ITEM2_X_SPATK) bs.AI_itemFlags[slot] |= 1 << AI_X_SPATK;
          if (eff(2) & ITEM2_X_ACCURACY) bs.AI_itemFlags[slot] |= 1 << AI_X_ACCURACY;
          if (eff(0) & ITEM0_DIRE_HIT) bs.AI_itemFlags[slot] |= 1 << AI_DIRE_HIT;
        } else {
          if (eff(1) & ITEM1_X_ATTACK) bs.AI_itemFlags[slot] |= 1 << AI_X_ATTACK;
          if (eff(1) & ITEM1_X_DEFENSE) bs.AI_itemFlags[slot] |= 1 << AI_X_DEFEND;
          if (eff(1) & ITEM1_X_SPEED) bs.AI_itemFlags[slot] |= 1 << AI_X_SPEED;
          if (eff(1) & ITEM1_X_SPATK) bs.AI_itemFlags[slot] |= 1 << AI_X_SPATK;
          if (eff(1) & ITEM1_X_SPDEF) bs.AI_itemFlags[slot] |= 1 << AI_X_SPDEF;
          if (eff(1) & ITEM1_X_ACCURACY) bs.AI_itemFlags[slot] |= 1 << AI_X_ACCURACY;
          if (eff(0) & ITEM0_DIRE_HIT) bs.AI_itemFlags[slot] |= 1 << AI_DIRE_HIT;
        }
        shouldUse = true;
        break;
      case AI_ITEM_GUARD_SPEC:
        if (G.disableStructs[a].isFirstTurn !== 0 && G.sideTimers[GetBattlerSide(a)].mistTimer === 0) shouldUse = true;
        break;
      case AI_ITEM_NOT_RECOGNIZABLE:
        // Quirk: an unrecognised item stops the whole search, even if a later item would do.
        return false;
    }

    if (shouldUse) {
      bs.chosenItem[slot * 2] = item;
      hist.trainerItems[i] = "ITEM_NONE";
      return true;
    }
  }
  return false;
}
