// The AI's turn: battle_ai_main.c's BattleAI_SetupAIData, BattleAI_ChooseMoveOrAction (singles and doubles) and
// the score-pass loop (BattleAI_DoAIProcessing), plus the order the game runs them in each turn:
//   1. choose action: AI_TrySwitchOrUseItem (switch / trainer item / use a move)
//   2. choose move: BattleAI_SetupAIData(0xF) then BattleAI_ChooseMoveOrAction
//   3. if every move scored low, the move choice answers AI_CHOICE_SWITCH and the game asks for the action
//      again, where ShouldSwitchIfAllBadMoves now switches.
// predictTurn() runs this once per combination of random outcomes and adds up the odds.

import { AI_CheckBadMove } from "./badMove.ts";
import { CheckMoveLimitations, IsAbilityPreventingEscape, SetRandomTarget } from "./bridge.ts";
import { gBattleMoves } from "./data.ts";
import {
  AI_DoubleBattle, AI_HPAware, AI_PreferBatonPass, AI_PreferStrongestMove, AI_Risky, AI_SetupFirstTurn, AI_TryToFaint,
} from "./passes.ts";
import { Rng, type Budget } from "./rng.ts";
import {
  BATTLE_PARTNER, C, G, MAX_MON_MOVES, emptyAiLogicData, gBitTable, setState, toS8, toU8, type BattleState,
} from "./state.ts";
import { AI_TrySwitchOrUseItem, GetMostSuitableMonToSwitchInto } from "./switch.ts";
import {
  AI_CalcDamage, AI_GetAbility, AI_GetHoldEffect, CountUsablePartyMons, GetAllyChosenMove, GetTotalBaseStat,
  IsTruantMonVulnerable, RecordLastUsedMoveByTarget,
} from "./util.ts";
import { AI_CheckViability } from "./viability.ts";
import { GetBattlerAbility, GetBattlerHoldEffectParam } from "./bridge.ts";

export const AI_CHOICE_FLEE = 4;
export const AI_CHOICE_WATCH = 5;
export const AI_CHOICE_SWITCH = 7;

type ScoreFn = (battlerAtk: number, battlerDef: number, move: string, score: number) => number;

/** sBattleAiFuncTable: one pass per AI flag bit. */
const AI_FUNC_TABLE: (ScoreFn | null)[] = [
  AI_CheckBadMove, // AI_FLAG_CHECK_BAD_MOVE
  AI_TryToFaint, // AI_FLAG_TRY_TO_FAINT
  AI_CheckViability, // AI_FLAG_CHECK_VIABILITY
  AI_SetupFirstTurn, // AI_FLAG_SETUP_FIRST_TURN
  AI_Risky, // AI_FLAG_RISKY
  AI_PreferStrongestMove, // AI_FLAG_PREFER_STRONGEST_MOVE
  AI_PreferBatonPass, // AI_FLAG_PREFER_BATON_PASS
  AI_DoubleBattle, // AI_FLAG_DOUBLE_BATTLE
  AI_HPAware, // AI_FLAG_HP_AWARE
  // Bits 9-28 have no pass. Roaming, Safari and first-battle passes are not modelled (never used by trainers).
];

/** BattleAI_SetupAIData */
export function BattleAI_SetupAIData(defaultScoreMoves: number): void {
  const flags = G.ai.aiFlags;
  G.ai.data = emptyAiLogicData();
  G.ai.aiFlags = flags;
  G.ai.aiAction = 0;
  G.ai.aiLogicId = 0;
  G.ai.movesetIndex = 0;
  G.ai.moveConsidered = "MOVE_NONE";
  G.ai.switchMon = false;
  for (const atk of G.ai.simulatedDmg) for (const def of atk) def.fill(0);
  // Moves start at 100, or 0 when not in defaultScoreMoves.
  for (let i = 0; i < MAX_MON_MOVES; i++) {
    G.ai.score[i] = defaultScoreMoves & 1 ? 100 : 0;
    defaultScoreMoves >>= 1;
  }
  const moveLimitations = CheckMoveLimitations(G.activeBattler, 0, 0xff);
  for (let i = 0; i < MAX_MON_MOVES; i++) if (gBitTable(i) & moveLimitations) G.ai.score[i] = 0;

  G.battlerAI = G.activeBattler;
  const ai = G.battlerAI;
  for (let target = 0; target < G.battlersCount; target++) {
    if (target === ai) continue;
    G.battlerTarget = target;
    for (let i = 0; i < MAX_MON_MOVES; i++) {
      let dmg = 0;
      const move = G.battleMons[ai].moves[i];
      if (gBattleMoves(move).power !== 0 && !(moveLimitations & gBitTable(i))) {
        dmg = AI_CalcDamage(move, ai, target);
        if (dmg === 0) dmg = 1;
      }
      G.ai.simulatedDmg[ai][target][i] = dmg;
    }
  }
  G.battlerTarget = SetRandomTarget(ai);
}

/** GetAiLogicData */
function GetAiLogicData(battlerAtk: number, battlerDef: number): void {
  const d = G.ai.data;
  d.atkAbility = AI_GetAbility(battlerAtk);
  d.atkItem = G.battleMons[battlerAtk].item;
  d.atkHoldEffect = AI_GetHoldEffect(battlerAtk);
  d.atkParam = GetBattlerHoldEffectParam(battlerAtk);
  d.atkSpecies = G.battleMons[battlerAtk].species;
  d.defAbility = AI_GetAbility(battlerDef);
  d.defItem = AI_GetHoldEffect(battlerDef) === "HOLD_EFFECT_NONE" ? "ITEM_NONE" : G.battleMons[battlerDef].item;
  d.defHoldEffect = AI_GetHoldEffect(battlerDef);
  d.defParam = GetBattlerHoldEffectParam(battlerDef);
  d.defSpecies = G.battleMons[battlerDef].species;
  d.battlerAtkPartner = BATTLE_PARTNER(battlerAtk);
  d.partnerMove = GetAllyChosenMove();
  d.atkPartnerAbility = AI_GetAbility(d.battlerAtkPartner);
  d.atkPartnerHoldEffect = AI_GetHoldEffect(d.battlerAtkPartner);
  d.battlerDefPartner = BATTLE_PARTNER(battlerDef);
  d.defPartnerAbility = AI_GetAbility(d.battlerDefPartner);
  d.defPartnerHoldEffect = AI_GetHoldEffect(d.battlerDefPartner);
}

/** The flag loop: for each set AI flag, run its pass over the 4 moves (BattleAI_DoAIProcessing). */
function runPasses(): void {
  let flags = G.ai.aiFlags >>> 0;
  G.ai.aiLogicId = 0;
  while (flags !== 0) {
    if (flags & 1) doAIProcessing();
    flags >>>= 1;
    G.ai.aiLogicId++;
    G.ai.movesetIndex = 0;
  }
}

function doAIProcessing(): void {
  const ai = G.battlerAI;
  for (G.ai.movesetIndex = 0; ; ) {
    const i = G.ai.movesetIndex;
    G.ai.moveConsidered = G.battleMons[ai].pp[i] === 0 ? "MOVE_NONE" : G.battleMons[ai].moves[i];
    if (G.ai.moveConsidered !== "MOVE_NONE" && G.ai.score[i] > 0) {
      const fn = AI_FUNC_TABLE[G.ai.aiLogicId];
      if (fn) {
        G.currentMove = G.ai.moveConsidered;
        // Quirk: score[] is s8, so a score pushed past 127 wraps to a negative number (and past -128 to positive).
        G.ai.score[i] = toS8(fn(ai, G.battlerTarget, G.ai.moveConsidered, G.ai.score[i]));
      }
    } else {
      G.ai.score[i] = 0;
    }
    G.ai.movesetIndex++;
    if (G.ai.movesetIndex >= MAX_MON_MOVES || G.ai.aiAction & AI_ACTION_DO_NOT_ATTACK) break;
  }
}
const AI_ACTION_DO_NOT_ATTACK = 0x0008;

/** ChooseMoveOrAction_Singles: returns a move index 0-3 or AI_CHOICE_SWITCH. */
function ChooseMoveOrAction_Singles(): number {
  const ai = G.battlerAI;
  RecordLastUsedMoveByTarget();
  GetAiLogicData(ai, G.battlerTarget);
  runPasses();
  for (let i = 0; i < MAX_MON_MOVES; i++) {
    G.battleStruct.aiFinalScore[ai][G.battlerTarget][i] = G.ai.score[i];
    G.battleStruct.aiSimulatedDamage[ai][G.battlerTarget][i] = G.ai.simulatedDmg[ai][G.battlerTarget][i];
  }

  G.activeBattler = ai;
  const mon = G.battleMons[ai];
  if (
    CountUsablePartyMons(ai) > 0 &&
    !IsAbilityPreventingEscape(ai) &&
    !(mon.status2 & (C.STATUS2_WRAPPED | C.STATUS2_ESCAPE_PREVENTION)) &&
    !(G.statuses3[ai] & C.STATUS3_ROOTED) &&
    G.ai.aiFlags & (C.AI_FLAG_CHECK_VIABILITY | C.AI_FLAG_CHECK_BAD_MOVE | C.AI_FLAG_TRY_TO_FAINT | C.AI_FLAG_PREFER_BATON_PASS)
  ) {
    // All moves look useless: switch, if the mon isn't weak and has at least half its HP.
    if (GetTotalBaseStat(mon.species) >= 310 && mon.hp >= Math.floor(mon.maxHP / 2)) {
      const cap = G.ai.aiFlags & C.AI_FLAG_CHECK_VIABILITY ? 95 : 93;
      let i = 0;
      for (; i < MAX_MON_MOVES; i++) if (G.ai.score[i] > cap) break;
      if (i === MAX_MON_MOVES && GetMostSuitableMonToSwitchInto() !== 6) {
        G.ai.switchMon = true;
        return AI_CHOICE_SWITCH;
      }
    }
    // Truant mon stuck against Protect or a two-turn move.
    if (
      GetBattlerAbility(ai) === "ABILITY_TRUANT" &&
      IsTruantMonVulnerable(ai, G.battlerTarget) &&
      G.disableStructs[ai].truantCounter &&
      mon.hp >= Math.floor(mon.maxHP / 2)
    ) {
      if (GetMostSuitableMonToSwitchInto() !== 6) {
        G.ai.switchMon = true;
        return AI_CHOICE_SWITCH;
      }
    }
  }

  // Pick among the best scores at random. Quirk: the best score is kept in a u8, while the scores are s8: a
  // negative score in slot 0 reads as 129-255 and beats every other move.
  let best = toU8(G.ai.score[0]);
  let considered = [0];
  for (let i = 1; i < MAX_MON_MOVES; i++) {
    if (mon.moves[i] === "MOVE_NONE") continue;
    if (best === G.ai.score[i]) considered.push(i);
    if (best < G.ai.score[i]) {
      best = toU8(G.ai.score[i]);
      considered = [i];
    }
  }
  return considered[G.rng.mod(considered.length)];
}

/** ChooseMoveOrAction_Doubles: scores each target, then picks the target with the best move. */
function ChooseMoveOrAction_Doubles(): number {
  const ai = G.battlerAI;
  const actionOrMoveIndex = [0xff, 0xff, 0xff, 0xff];
  const bestForTarget = [-1, -1, -1, -1];
  for (let i = 0; i < 4; i++) {
    if (i === ai || i >= G.battlersCount || G.battleMons[i].hp === 0) continue;
    BattleAI_SetupAIData(0xf);
    G.battlerTarget = i;
    GetAiLogicData(ai, i);
    if ((i & 1) !== (ai & 1)) RecordLastUsedMoveByTarget();
    runPasses();
    // Same u8/s8 mix as in singles.
    let best = toU8(G.ai.score[0]);
    let idx = [0];
    for (let j = 1; j < MAX_MON_MOVES; j++) {
      if (G.battleMons[ai].moves[j] === "MOVE_NONE") continue;
      if (best === G.ai.score[j]) idx.push(j);
      if (best < G.ai.score[j]) {
        best = toU8(G.ai.score[j]);
        idx = [j];
      }
    }
    actionOrMoveIndex[i] = idx[G.rng.mod(idx.length)];
    bestForTarget[i] = best;
    // Don't target the ally with fewer than 100 points.
    if (i === (ai ^ 2) && bestForTarget[i] < 100) bestForTarget[i] = -1;
    for (let j = 0; j < MAX_MON_MOVES; j++) {
      G.battleStruct.aiFinalScore[ai][i][j] = G.ai.score[j];
      G.battleStruct.aiSimulatedDamage[ai][i][j] = G.ai.simulatedDmg[ai][i][j];
    }
  }
  let most = bestForTarget[0];
  let targets = [0];
  for (let i = 1; i < 4; i++) {
    if (most === bestForTarget[i]) targets.push(i);
    if (most < bestForTarget[i]) {
      most = bestForTarget[i];
      targets = [i];
    }
  }
  G.battlerTarget = targets[G.rng.mod(targets.length)];
  return actionOrMoveIndex[G.battlerTarget];
}

/** BattleAI_ChooseMoveOrAction */
export function BattleAI_ChooseMoveOrAction(): number {
  return G.battleTypeFlags & C.BATTLE_TYPE_DOUBLE ? ChooseMoveOrAction_Doubles() : ChooseMoveOrAction_Singles();
}

// ---------- One turn, and its odds ----------

export type AiChoice =
  | { kind: "move"; moveIndex: number; move: string; target: number }
  | { kind: "switch"; partyIndex: number; reason: "switch check" | "all moves bad" }
  | { kind: "item"; item: string };

/** The AI battler's whole decision for this turn. */
export function aiTurn(aiBattler: number): AiChoice {
  G.activeBattler = aiBattler;
  const action = AI_TrySwitchOrUseItem();
  if (action.action === "switch") return { kind: "switch", partyIndex: action.partyIndex, reason: "switch check" };
  if (action.action === "item") return { kind: "item", item: action.item };

  G.activeBattler = aiBattler;
  BattleAI_SetupAIData(0xf);
  const choice = BattleAI_ChooseMoveOrAction();
  if (choice === AI_CHOICE_SWITCH) {
    // The game asks for the action again; switchMon now makes ShouldSwitch say yes.
    G.activeBattler = aiBattler;
    const again = AI_TrySwitchOrUseItem();
    if (again.action === "switch") return { kind: "switch", partyIndex: again.partyIndex, reason: "all moves bad" };
    if (again.action === "item") return { kind: "item", item: again.item };
    return { kind: "move", moveIndex: 0, move: G.battleMons[aiBattler].moves[0], target: G.battlerTarget };
  }
  return { kind: "move", moveIndex: choice, move: G.battleMons[aiBattler].moves[choice], target: G.battlerTarget };
}

export interface MoveScoreStats {
  move: string;
  /** Final score distribution (as the game stores it, s8). */
  scores: Map<number, number>;
  /** Expected damage the AI simulated against the target (AI_CalcDamage). */
  simulatedDmg: number;
}

export interface TurnPrediction {
  /** Each distinct choice with its probability, most likely first. */
  choices: { choice: AiChoice; p: number }[];
  /** Per move slot of the AI battler, the final scores it got (only in runs that scored moves). */
  moveScores: MoveScoreStats[];
  /** How the odds were computed. */
  method: "exact" | "sampled";
  runs: number;
}

const choiceKey = (c: AiChoice) =>
  c.kind === "move" ? `m${c.moveIndex}:${c.target}` : c.kind === "switch" ? `s${c.partyIndex}:${c.reason}` : `i${c.item}`;

/**
 * Predicts the AI's turn. `build` must return a fresh state each call (the AI changes it as it thinks).
 */
export function predictTurn(build: () => BattleState, aiBattler: number, budget: Budget = {}): TurnPrediction {
  const { outcomes: runs, exact } = Rng.enumerate((rng) => {
    const s = build();
    s.rng = rng;
    setState(s);
    const choice = aiTurn(aiBattler);
    const scored = G.ai.moveConsidered !== "MOVE_NONE" || G.ai.score.some((x) => x !== 0);
    return { choice, scores: scored ? [...G.ai.score] : null, dmg: G.ai.simulatedDmg[aiBattler][G.battlerTarget].slice() };
  }, budget);
  const totals = new Map<string, { choice: AiChoice; p: number }>();
  const first = build();
  const moveScores: MoveScoreStats[] = first.battleMons[aiBattler].moves.map((move) => ({
    move, scores: new Map(), simulatedDmg: 0,
  }));
  for (const { result, p } of runs) {
    const k = choiceKey(result.choice);
    const t = totals.get(k);
    if (t) t.p += p;
    else totals.set(k, { choice: result.choice, p });
    if (result.scores) {
      result.scores.forEach((sc, i) => moveScores[i].scores.set(sc, (moveScores[i].scores.get(sc) ?? 0) + p));
      result.dmg.forEach((d, i) => (moveScores[i].simulatedDmg = Math.max(moveScores[i].simulatedDmg, d)));
    }
  }
  return {
    choices: [...totals.values()].sort((a, b) => b.p - a.p),
    moveScores,
    method: exact ? "exact" : "sampled",
    runs: runs.length,
  };
}

/**
 * Who the AI sends in when the Pokémon in this slot faints (OpponentHandleChoosePokemon): GetMostSuitableMonToSwitchInto,
 * and when that finds nothing, the first usable Pokémon in party order. Returns each party index with its odds; an
 * empty list means the trainer has no one left.
 */
export function predictReplacement(build: () => BattleState, aiBattler: number, budget: Budget = {}): { partyIndex: number; p: number }[] {
  const { outcomes } = Rng.enumerate((rng) => {
    const s = build();
    s.rng = rng;
    setState(s);
    const a = aiBattler;
    const party = G.enemyParty;
    const slotIdx = G.battlerPartyIndexes[a];
    G.battleMons[a].hp = 0;
    if (party[slotIdx]) party[slotIdx].hp = 0;
    G.battleStruct.monToSwitchIntoId[a] = PARTY_SIZE_N;
    G.battleStruct.AI_monToSwitchIntoId[a] = PARTY_SIZE_N;
    G.activeBattler = a;
    let id = GetMostSuitableMonToSwitchInto();
    if (id === PARTY_SIZE_N) {
      const partner = G.battlerPartyIndexes[a ^ 2];
      const doubles = s.battleTypeFlags & C.BATTLE_TYPE_DOUBLE;
      id = party.findIndex((m, i) => m.species !== "SPECIES_NONE" && m.hp > 0 && i !== slotIdx && !(doubles && i === partner));
      if (id < 0) id = PARTY_SIZE_N;
    }
    return id;
  }, budget);
  const totals = new Map<number, number>();
  for (const { result, p } of outcomes) if (result !== PARTY_SIZE_N) totals.set(result, (totals.get(result) ?? 0) + p);
  return [...totals].map(([partyIndex, p]) => ({ partyIndex, p })).sort((x, y) => y.p - x.p);
}
const PARTY_SIZE_N = 6;
