// AI_CheckViability (battle_ai_main.c): the AI_FLAG_CHECK_VIABILITY score pass. It nudges each move's score up or
// down by move effect, with many random rolls. Returns the new score; main.ts stores it as s8.

import {
  C, G, GetBattlerSide, IsBattlerAlive, IsDoubleBattle, MAX_STAT_STAGE, DEFAULT_STAT_STAGE,
  B_SIDE_PLAYER, STAT_ATK, STAT_DEF, STAT_SPEED, STAT_SPATK, STAT_SPDEF, STAT_ACC, STAT_EVASION, idiv, toU8, toU16,
} from "./state.ts";
import { gBattleMoves, moveHasFlag, ItemId_GetHoldEffectParam, ItemId_GetPocket } from "./data.ts";
import {
  AI_RandLessThan, AI_GetMoveEffectiveness, IsValidDoubleBattle, GetHealthPercentage, IsTargetingPartner,
  IsBattlerIncapacitated, CanTargetFaintAi, GetMoveDamageResult, HasOnlyMovesWithSplit, CanIndexMoveFaintTarget,
  IncreaseSleepScore, MovesWithSplitUnusable, HasMoveWithSplit, IsAiFaster, ShouldLowerAttack, ShouldLowerDefense,
  ShouldLowerSpAtk, ShouldLowerSpDef, ShouldLowerAccuracy, ShouldLowerEvasion, IncreaseStatUpScore,
  AI_WeatherHasEffect, AnyStatIsRaised, PartnerHasSameMoveEffectWithoutTarget, CountPositiveStatStages,
  CountNegativeStatStages, AI_MoveMakesContact, ShouldTryToFlinch, ShouldRecover, IncreasePoisonScore,
  ShouldSetScreen, AI_CanSleep, HasMoveEffect, ShouldTrap, TestMoveFlagsInMoveset, IncreaseConfusionScore,
  IncreaseParalyzeScore, HasDamagingMove, IsBattlerTrapped, ShouldPivot, CountUsablePartyMons, CanMoveFaintBattler,
  IsEncoreEncouragedEffect, ShouldAbsorb, IsWakeupTurn, HasMoveWithLowAccuracy, ShouldUseWishAromatherapy,
  ShouldPoisonSelf, ShouldBurnSelf, ProtectChecks, HasMoveWithType, ShouldSetSandstorm, ShouldSetHail, ShouldSetRain,
  ShouldSetSun, BattlerWillFaintFromSecondaryDamage, IsHazardMoveEffect, IncreaseBurnScore, IsAffectedByPowder,
  HasDamagingMoveOfType, AI_CanBeBurned, IsAbilityOfRating, GetAbilityRating, IsRecycleEncouragedItem,
  IsStatBoostingBerry, ShouldRestoreHpBerry, CanAIFaintTarget, CanTargetFaintAiWithMod, CanKnockOffItem, HasMove,
  GetBattlerSideSpeedAverage, HasSleepMoveWithLowAccuracy, IsHealingMoveEffect, HasHealingEffect,
  AI_GetTypeEffectiveness, ShouldFakeOut,
} from "./util.ts";
import {
  GetMovePriority, GetWhoStrikesFirst, IS_MOVE_STATUS, IS_BATTLER_OF_TYPE, GetBattleMoveSplit, IsBattlerGrounded,
  CanBattlerGetOrLoseItem, GetNaturePowerMove, IsRolePlayBannedAbilityAtk, IsRolePlayBannedAbility, GetUsedHeldItem,
} from "./bridge.ts";
import { ShouldSwitch } from "./switch.ts";

/** gLastMoves value 0xFFFF ("unavailable"). */
const MOVE_UNAVAILABLE = "MOVE_UNAVAILABLE";
/** NUM_STATS + 2 (accuracy and evasion). Note: C.NUM_BATTLE_STATS in constants.json is wrong (2). */
const NUM_BATTLE_STATS = 8;
const AI_CHECK_FASTER = 0;
const AI_CHECK_SLOWER = 1;

/** A move's target bits (targets are names, possibly "A | B"). */
function moveTargetBits(move: string): number {
  const consts = C as unknown as Record<string, number>;
  return gBattleMoves(move)
    .target.split("|")
    .reduce((bits, t) => bits | (consts[t.trim()] ?? 0), 0);
}

const isChoice = (he: string) =>
  he === "HOLD_EFFECT_CHOICE_BAND" || he === "HOLD_EFFECT_CHOICE_SCARF" || he === "HOLD_EFFECT_CHOICE_SPECS";

// TODO(port): IsPinchBerryItemEffect is called by the C but is not defined anywhere in the source snapshot.
// This is the RHH battle_engine version of it (stat pinch berries, Micle, Custap).
function IsPinchBerryItemEffect(holdEffect: string): boolean {
  switch (holdEffect) {
    case "HOLD_EFFECT_ATTACK_UP":
    case "HOLD_EFFECT_DEFENSE_UP":
    case "HOLD_EFFECT_SPEED_UP":
    case "HOLD_EFFECT_SP_ATTACK_UP":
    case "HOLD_EFFECT_SP_DEFENSE_UP":
    case "HOLD_EFFECT_CRITICAL_UP":
    case "HOLD_EFFECT_RANDOM_STAT_UP":
    case "HOLD_EFFECT_MICLE_BERRY":
    case "HOLD_EFFECT_CUSTAP_BERRY":
      return true;
  }
  return false;
}

// Quirk: Sandstorm passes the hold effect where ShouldSetSandstorm expects an ability. The game compares the raw
// numbers, so a hold effect whose id equals one of the abilities it checks counts as that ability.
// (HOLD_EFFECT_CURE_CONFUSION 8 = ABILITY_SAND_VEIL, HOLD_EFFECT_RESIST_BERRY 98 = ABILITY_MAGIC_GUARD,
// HOLD_EFFECT_LUMINOUS_MOSS 142 = ABILITY_OVERCOAT, HOLD_EFFECT_Z_CRYSTAL 159 = ABILITY_SAND_FORCE; nothing is 146
// = ABILITY_SAND_RUSH.)
function holdEffectAsSandAbility(holdEffect: string): string {
  switch (holdEffect) {
    case "HOLD_EFFECT_CURE_CONFUSION": return "ABILITY_SAND_VEIL";
    case "HOLD_EFFECT_RESIST_BERRY": return "ABILITY_MAGIC_GUARD";
    case "HOLD_EFFECT_LUMINOUS_MOSS": return "ABILITY_OVERCOAT";
    case "HOLD_EFFECT_Z_CRYSTAL": return "ABILITY_SAND_FORCE";
  }
  return "ABILITY_NONE";
}

export function AI_CheckViability(battlerAtk: number, battlerDef: number, move: string, score: number): number {
  const D = G.ai.data;
  const moveEffect = gBattleMoves(move).effect;
  const effectiveness = toU8(AI_GetMoveEffectiveness(move, battlerAtk, battlerDef));
  // Quirk: priority is stored in a u8, so negative priority becomes large and counts as "> 0" below.
  const atkPriority = toU8(GetMovePriority(battlerAtk, move));
  let predictedMove = G.lastMoves[battlerDef];
  const isDoubleBattle = IsValidDoubleBattle(battlerAtk);
  let i: number;
  const atkHpPercent = toU8(GetHealthPercentage(battlerAtk));
  const defHpPercent = toU8(GetHealthPercentage(battlerDef));

  if (IsTargetingPartner(battlerAtk, battlerDef)) return score;

  // Moves that never miss
  if (!IS_MOVE_STATUS(move) && gBattleMoves(move).accuracy === 0) {
    if (G.battleMons[battlerDef].statStages[STAT_EVASION] >= 10 || G.battleMons[battlerAtk].statStages[STAT_ACC] <= 2)
      score++;
    if (AI_RandLessThan(100)
      && (G.battleMons[battlerDef].statStages[STAT_EVASION] >= 8 || G.battleMons[battlerAtk].statStages[STAT_ACC] <= 4))
      score++;
  }

  // High crit ratio
  if (moveHasFlag(move, "FLAG_HIGH_CRIT") && effectiveness >= C.AI_EFFECTIVENESS_x2 && AI_RandLessThan(128))
    score++;

  // Quirk: checks whether the AI can KO the target and the target moves first (the comment in the game says the
  // opposite); priority moves (and, via the u8 above, negative-priority ones) get +1, others -1.
  if (!IsBattlerIncapacitated(battlerDef, D.defAbility)
    && CanTargetFaintAi(battlerAtk, battlerDef)
    && GetWhoStrikesFirst(battlerAtk, battlerDef, true) === 1) {
    if (atkPriority > 0) score++;
    else score--;
  }

  if (gBattleMoves(move).power !== 0 && GetMoveDamageResult(move) === C.MOVE_POWER_WEAK) score--;

  if (G.ai.aiFlags & C.AI_FLAG_PREFER_STATUS_MOVES && IS_MOVE_STATUS(move) && effectiveness !== C.AI_EFFECTIVENESS_x0)
    score++;

  if ((G.battleMons[battlerAtk].status1 & C.STATUS1_FREEZE) && moveHasFlag(move, "FLAG_THAW_USER"))
    score += (G.battleTypeFlags & C.BATTLE_TYPE_DOUBLE) ? 20 : 10;

  // Burned attacker
  if (G.battleMons[battlerAtk].status1 & C.STATUS1_BURN) {
    switch (D.atkAbility) {
      case "ABILITY_GUTS":
        break;
      case "ABILITY_NATURAL_CURE":
        // Sets the score outright, to make the AI switch out.
        if (G.ai.aiFlags & C.AI_FLAG_SMART_SWITCHING && HasOnlyMovesWithSplit(battlerAtk, "SPLIT_PHYSICAL", true))
          score = 90;
        break;
      default:
        if (GetBattleMoveSplit(move) === "SPLIT_PHYSICAL" && gBattleMoves(move).effect !== "EFFECT_FACADE") score -= 2;
        break;
    }
  }

  // Choice-locked: penalise every move when the AI can't 2HKO, or the foe outspeeds and KOs.
  if (isChoice(D.atkHoldEffect)) {
    if (!CanIndexMoveFaintTarget(battlerAtk, battlerDef, G.ai.movesetIndex, 2)
      || (CanTargetFaintAi(battlerDef, battlerAtk) && GetWhoStrikesFirst(battlerDef, battlerAtk, true) === 0))
      score -= 20;
  }

  // Abilities that boost on a KO
  switch (D.atkAbility) {
    case "ABILITY_MOXIE":
    case "ABILITY_BEAST_BOOST":
    case "ABILITY_SOUL_HEART":
    case "ABILITY_CHILLING_NEIGH":
    case "ABILITY_GRIM_NEIGH":
    case "ABILITY_AS_ONE_ICE_RIDER":
    case "ABILITY_AS_ONE_SHADOW_RIDER":
      if (GetWhoStrikesFirst(battlerAtk, battlerDef, true) === 0) {
        if (CanIndexMoveFaintTarget(battlerAtk, battlerDef, G.ai.movesetIndex, 0)) score += 8;
      }
      break;
  }

  // Move effects
  switch (moveEffect) {
    case "EFFECT_HIT":
    case "EFFECT_POISON_HIT":
    case "EFFECT_BURN_HIT":
    case "EFFECT_FREEZE_HIT":
    case "EFFECT_PARALYZE_HIT":
      break;
    case "EFFECT_SLEEP":
    case "EFFECT_YAWN":
      score = IncreaseSleepScore(battlerAtk, battlerDef, move, score);
      break;
    case "EFFECT_ABSORB":
      if (D.atkHoldEffect === "HOLD_EFFECT_BIG_ROOT") score++;
      if (effectiveness <= C.AI_EFFECTIVENESS_x0_5 && AI_RandLessThan(50)) score -= 3;
      break;
    case "EFFECT_EXPLOSION":
    case "EFFECT_MEMENTO":
      if (G.ai.aiFlags & C.AI_FLAG_WILL_SUICIDE && G.battleMons[battlerDef].statStages[STAT_EVASION] < 7) {
        if (atkHpPercent < 50 && AI_RandLessThan(128)) score++;
      }
      break;
    case "EFFECT_MIRROR_MOVE":
      // Re-runs the whole pass (random rolls included) for the move it would copy.
      if (predictedMove !== "MOVE_NONE")
        return AI_CheckViability(battlerAtk, battlerDef, G.lastMoves[battlerDef], score);
      break;
    // Stat raising
    case "EFFECT_ATTACK_UP":
    case "EFFECT_ATTACK_UP_2":
      if (MovesWithSplitUnusable(battlerAtk, battlerDef, "SPLIT_PHYSICAL")) {
        score -= 8;
        break;
      } else if (G.battleMons[battlerAtk].statStages[STAT_ATK] < 9) {
        if (atkHpPercent > 90 && AI_RandLessThan(128)) {
          score += 2;
          break;
        }
      }
      if (!AI_RandLessThan(100)) score--;
      break;
    case "EFFECT_DEFENSE_UP":
    case "EFFECT_DEFENSE_UP_2":
    case "EFFECT_DEFENSE_UP_3":
      if (!HasMoveWithSplit(battlerDef, "SPLIT_PHYSICAL")) score -= 2;
      if (atkHpPercent > 90 && AI_RandLessThan(128)) score += 2;
      else if (atkHpPercent > 70 && AI_RandLessThan(200)) break;
      else if (atkHpPercent < 40) score -= 2;
      break;
    case "EFFECT_SPEED_UP":
    case "EFFECT_SPEED_UP_2":
      if (IsAiFaster(AI_CHECK_SLOWER)) {
        if (!AI_RandLessThan(70)) score += 3;
      } else {
        score -= 3;
      }
      break;
    case "EFFECT_SPECIAL_ATTACK_UP":
    case "EFFECT_SPECIAL_ATTACK_UP_2":
    case "EFFECT_SPECIAL_ATTACK_UP_3":
      if (MovesWithSplitUnusable(battlerAtk, battlerDef, "SPLIT_SPECIAL")) {
        score -= 8;
        break;
      } else if (G.battleMons[battlerAtk].statStages[STAT_SPATK] < 9) {
        if (atkHpPercent > 90 && AI_RandLessThan(128)) {
          score += 2;
          break;
        }
      }
      if (!AI_RandLessThan(100)) score--;
      break;
    case "EFFECT_SPECIAL_DEFENSE_UP":
    case "EFFECT_SPECIAL_DEFENSE_UP_2":
      if (!HasMoveWithSplit(battlerDef, "SPLIT_SPECIAL")) score -= 2;
      if (atkHpPercent > 90 && AI_RandLessThan(128)) score += 2;
      else if (GetHealthPercentage(battlerAtk) > 70 && AI_RandLessThan(200)) break;
      else if (GetHealthPercentage(battlerAtk) < 40) score -= 2;
      break;
    case "EFFECT_ACCURACY_UP":
    case "EFFECT_ACCURACY_UP_2":
      if (G.battleMons[battlerAtk].statStages[STAT_ACC] >= 9 && !AI_RandLessThan(50)) score -= 2;
      else if (atkHpPercent <= 70) score -= 2;
      else score++;
      break;
    case "EFFECT_EVASION_UP":
    case "EFFECT_EVASION_UP_2":
      if (atkHpPercent > 90 && !AI_RandLessThan(100)) score += 3;
      if (G.battleMons[battlerAtk].statStages[STAT_EVASION] > 9 && AI_RandLessThan(128)) score--;
      if ((G.battleMons[battlerDef].status1 & C.STATUS1_PSN_ANY) && atkHpPercent >= 50 && !AI_RandLessThan(80))
        score += 3;
      if (G.statuses3[battlerDef] & C.STATUS3_LEECHSEED && !AI_RandLessThan(70)) score += 3;
      if (G.statuses3[battlerAtk] & C.STATUS3_ROOTED && AI_RandLessThan(128)) score += 2;
      if (G.battleMons[battlerDef].status2 & C.STATUS2_CURSED && !AI_RandLessThan(70)) score += 3;
      if (atkHpPercent < 70 || G.battleMons[battlerAtk].statStages[STAT_EVASION] === DEFAULT_STAT_STAGE) break;
      else if (atkHpPercent < 40 || defHpPercent < 40) score -= 2;
      else if (!AI_RandLessThan(70)) score -= 2;
      break;
    // Stat lowering
    case "EFFECT_ATTACK_DOWN":
    case "EFFECT_ATTACK_DOWN_2":
      if (!ShouldLowerAttack(battlerAtk, battlerDef, D.defAbility)) score -= 2;
      if (G.battleMons[battlerDef].statStages[STAT_ATK] < DEFAULT_STAT_STAGE) score--;
      else if (atkHpPercent <= 90) score--;
      if (G.battleMons[battlerDef].statStages[STAT_ATK] > 3 && !AI_RandLessThan(50)) score -= 2;
      else if (defHpPercent < 70) score -= 2;
      break;
    case "EFFECT_DEFENSE_DOWN":
    case "EFFECT_DEFENSE_DOWN_2":
      if (!ShouldLowerDefense(battlerAtk, battlerDef, D.defAbility)) score -= 2;
      if ((atkHpPercent < 70 && !AI_RandLessThan(50))
        || (G.battleMons[battlerDef].statStages[STAT_DEF] <= 3 && !AI_RandLessThan(50)))
        score -= 2;
      if (defHpPercent <= 70) score -= 2;
      break;
    case "EFFECT_SPEED_DOWN":
    case "EFFECT_SPEED_DOWN_2":
      if (IsAiFaster(AI_CHECK_FASTER)) score -= 3;
      else if (!AI_RandLessThan(70)) score += 2;
      break;
    case "EFFECT_SPECIAL_ATTACK_DOWN":
    case "EFFECT_SPECIAL_ATTACK_DOWN_2":
      if (!ShouldLowerSpAtk(battlerAtk, battlerDef, D.defAbility)) score -= 2;
      if (G.battleMons[battlerDef].statStages[STAT_SPATK] < DEFAULT_STAT_STAGE) score--;
      else if (atkHpPercent <= 90) score--;
      if (G.battleMons[battlerDef].statStages[STAT_SPATK] > 3 && !AI_RandLessThan(50)) score -= 2;
      else if (defHpPercent < 70) score -= 2;
      break;
    case "EFFECT_SPECIAL_DEFENSE_DOWN":
    case "EFFECT_SPECIAL_DEFENSE_DOWN_2":
      if (!ShouldLowerSpDef(battlerAtk, battlerDef, D.defAbility)) score -= 2;
      if ((atkHpPercent < 70 && !AI_RandLessThan(50))
        || (G.battleMons[battlerDef].statStages[STAT_SPDEF] <= 3 && !AI_RandLessThan(50)))
        score -= 2;
      if (defHpPercent <= 70) score -= 2;
      break;
    case "EFFECT_ACCURACY_DOWN":
    case "EFFECT_ACCURACY_DOWN_2":
      // Quirk: the penalty applies when lowering accuracy IS worthwhile (missing "!").
      if (ShouldLowerAccuracy(battlerAtk, battlerDef, D.defAbility)) score -= 2;
      if ((atkHpPercent < 70 || defHpPercent < 70) && AI_RandLessThan(100)) score--;
      if (G.battleMons[battlerDef].statStages[STAT_ACC] <= 4 && !AI_RandLessThan(80)) score -= 2;
      if (G.battleMons[battlerDef].status1 & C.STATUS1_PSN_ANY && !AI_RandLessThan(70)) score += 2;
      if (G.statuses3[battlerDef] & C.STATUS3_LEECHSEED && !AI_RandLessThan(70)) score += 2;
      if (G.statuses3[battlerDef] & C.STATUS3_ROOTED && AI_RandLessThan(128)) score++;
      if (G.battleMons[battlerDef].status2 & C.STATUS2_CURSED && !AI_RandLessThan(70)) score += 2;
      if (atkHpPercent > 70 || G.battleMons[battlerDef].statStages[STAT_ACC] < DEFAULT_STAT_STAGE) break;
      else if (atkHpPercent < 40 || defHpPercent < 40 || !AI_RandLessThan(70)) score -= 2;
      break;
    case "EFFECT_EVASION_DOWN":
    case "EFFECT_EVASION_DOWN_2":
      if (!ShouldLowerEvasion(battlerAtk, battlerDef, D.defAbility)) score -= 2;
      if ((atkHpPercent < 70 || G.battleMons[battlerDef].statStages[STAT_EVASION] <= 3) && !AI_RandLessThan(50))
        score -= 2;
      if (defHpPercent <= 70) score -= 2;
      if (G.battleMons[battlerAtk].statStages[STAT_ACC] < DEFAULT_STAT_STAGE) score++;
      if (G.battleMons[battlerDef].statStages[STAT_EVASION] < 7 || D.atkAbility === "ABILITY_NO_GUARD") score -= 2;
      break;
    case "EFFECT_BIDE":
      if (atkHpPercent < 90) score -= 2;
      break;
    case "EFFECT_DREAM_EATER":
      if (!(G.battleMons[battlerDef].status1 & C.STATUS1_SLEEP)) break;
      score++;
      break; // (falls through to Acupressure in the game, which does nothing)
    case "EFFECT_ACUPRESSURE":
      break;
    case "EFFECT_ATTACK_ACCURACY_UP":
      score = IncreaseStatUpScore(battlerAtk, battlerDef, STAT_ATK, score);
      score = IncreaseStatUpScore(battlerAtk, battlerDef, STAT_ACC, score);
      break;
    case "EFFECT_GROWTH":
    case "EFFECT_ATTACK_SPATK_UP":
      if (moveEffect === "EFFECT_GROWTH") {
        if ((AI_WeatherHasEffect() && G.battleWeather & C.WEATHER_SUN_ANY
          && D.atkHoldEffect !== "HOLD_EFFECT_UTILITY_UMBRELLA")
          || D.atkAbility === "ABILITY_CHLOROPLAST")
          score++;
        // falls through to Work Up
      }
      if (GetHealthPercentage(battlerAtk) <= 40 || D.atkAbility === "ABILITY_CONTRARY") break;
      if (HasMoveWithSplit(battlerAtk, "SPLIT_PHYSICAL"))
        score = IncreaseStatUpScore(battlerAtk, battlerDef, STAT_ATK, score);
      else if (HasMoveWithSplit(battlerAtk, "SPLIT_SPECIAL"))
        score = IncreaseStatUpScore(battlerAtk, battlerDef, STAT_SPATK, score);
      break;
    case "EFFECT_HAZE":
      // Quirk: the break is not inside the if, so Haze always stops here and never gets Roar's bonus below.
      if (AnyStatIsRaised(D.battlerAtkPartner)
        || PartnerHasSameMoveEffectWithoutTarget(D.battlerAtkPartner, move, D.partnerMove))
        score -= 3;
      break;
    case "EFFECT_ROAR":
    case "EFFECT_CLEAR_SMOG":
      if (isDoubleBattle)
        score += Math.min(CountPositiveStatStages(battlerDef) + CountPositiveStatStages(D.battlerDefPartner), 7);
      else
        score += Math.min(CountPositiveStatStages(battlerDef), 4);
      break;
    case "EFFECT_MULTI_HIT":
    case "EFFECT_DOUBLE_HIT":
    case "EFFECT_TRIPLE_KICK":
      if (AI_MoveMakesContact(D.atkAbility, D.atkHoldEffect, move)
        && D.atkAbility !== "ABILITY_MAGIC_GUARD"
        && D.defHoldEffect === "HOLD_EFFECT_ROCKY_HELMET")
        score -= 2;
      break;
    case "EFFECT_CONVERSION":
      if (!IS_BATTLER_OF_TYPE(battlerAtk, gBattleMoves(G.battleMons[battlerAtk].moves[0]).type)) score++;
      break;
    case "EFFECT_FLINCH_HIT":
      score += ShouldTryToFlinch(battlerAtk, battlerDef, D.atkAbility, D.defAbility, move);
      break;
    case "EFFECT_SWALLOW":
      if (G.disableStructs[battlerAtk].stockpileCounter === 0) {
        break;
      } else {
        let healPercent = 0;
        switch (G.disableStructs[battlerAtk].stockpileCounter) {
          case 1: healPercent = 25; break;
          case 2: healPercent = 50; break;
          case 3: healPercent = 100; break;
          default: break;
        }
        if (ShouldRecover(battlerAtk, battlerDef, move, healPercent)) score += 2;
      }
      break;
    case "EFFECT_RESTORE_HP":
    case "EFFECT_SOFTBOILED":
    case "EFFECT_ROOST":
    case "EFFECT_MORNING_SUN":
    case "EFFECT_SYNTHESIS":
    case "EFFECT_MOONLIGHT":
      if (ShouldRecover(battlerAtk, battlerDef, move, 50)) score += 3;
      if (D.atkHoldEffect === "HOLD_EFFECT_BIG_ROOT") score++;
      break;
    case "EFFECT_TOXIC":
    case "EFFECT_POISON":
      score = IncreasePoisonScore(battlerAtk, battlerDef, move, score);
      break;
    case "EFFECT_LIGHT_SCREEN":
    case "EFFECT_REFLECT":
    case "EFFECT_AURORA_VEIL":
      if (ShouldSetScreen(battlerAtk, battlerDef, moveEffect)) {
        score += 5;
        if (D.atkHoldEffect === "HOLD_EFFECT_LIGHT_CLAY") score += 2;
        if (G.ai.aiFlags & C.AI_FLAG_SCREENER) score += 2;
      }
      break;
    case "EFFECT_REST":
      if (!AI_CanSleep(battlerAtk, D.atkAbility)) {
        break;
      } else if (ShouldRecover(battlerAtk, battlerDef, move, 100)) {
        // Quirk: the Sleep Talk and Snore checks pass their arguments to HasMoveEffect in the wrong order (the
        // effect id as the battler, the battler as the effect), so they read out-of-range memory in the game.
        // TODO(port): treated as false; the real result depends on unrelated RAM.
        const sleepTalkQuirk = false;
        const snoreQuirk = false;
        if (D.atkHoldEffect === "HOLD_EFFECT_CURE_SLP"
          || D.atkHoldEffect === "HOLD_EFFECT_CURE_STATUS"
          || sleepTalkQuirk
          || snoreQuirk
          || D.atkAbility === "ABILITY_SHED_SKIN"
          || D.atkAbility === "ABILITY_EARLY_BIRD"
          || (G.battleWeather & C.WEATHER_RAIN_ANY && G.wishFutureKnock.weatherDuration !== 1
            && D.atkAbility === "ABILITY_HYDRATION" && D.atkHoldEffect !== "HOLD_EFFECT_UTILITY_UMBRELLA"))
          score += 2;
        else
          score++;
      }
      break;
    case "EFFECT_OHKO":
      if (G.statuses3[battlerAtk] & C.STATUS3_ALWAYS_HITS) score += 5;
      break;
    case "EFFECT_TRAP":
    case "EFFECT_MEAN_LOOK":
      if (HasMoveEffect(battlerDef, "EFFECT_RAPID_SPIN")
        || (C.B_GHOSTS_ESCAPE >= C.GEN_6 && IS_BATTLER_OF_TYPE(battlerDef, "Ghost"))
        || G.battleMons[battlerDef].status2 & C.STATUS2_WRAPPED) {
        break;
      } else if (ShouldTrap(battlerAtk, battlerDef, move)) {
        score += 5;
      }
      break;
    case "EFFECT_MIST":
      if (G.ai.aiFlags & C.AI_FLAG_SCREENER) score += 2;
      break;
    case "EFFECT_FOCUS_ENERGY":
    case "EFFECT_LASER_FOCUS":
      if (D.atkAbility === "ABILITY_SUPER_LUCK"
        || D.atkAbility === "ABILITY_SNIPER"
        || D.atkHoldEffect === "HOLD_EFFECT_SCOPE_LENS"
        || TestMoveFlagsInMoveset(battlerAtk, "FLAG_HIGH_CRIT"))
        score += 2;
      break;
    case "EFFECT_CONFUSE_HIT":
    case "EFFECT_CONFUSE":
      if (moveEffect === "EFFECT_CONFUSE_HIT" && D.atkAbility === "ABILITY_SERENE_GRACE") score++;
      score = IncreaseConfusionScore(battlerAtk, battlerDef, move, score);
      break;
    case "EFFECT_PARALYZE":
      score = IncreaseParalyzeScore(battlerAtk, battlerDef, move, score);
      break;
    case "EFFECT_ATTACK_DOWN_HIT":
    case "EFFECT_DEFENSE_DOWN_HIT":
    case "EFFECT_SPECIAL_ATTACK_DOWN_HIT":
    case "EFFECT_SPECIAL_DEFENSE_DOWN_HIT":
    case "EFFECT_ACCURACY_DOWN_HIT":
    case "EFFECT_EVASION_DOWN_HIT":
      if (D.atkAbility === "ABILITY_SERENE_GRACE" && D.defAbility !== "ABILITY_CONTRARY") score += 2;
      break;
    case "EFFECT_SPEED_DOWN_HIT":
      if (IsAiFaster(AI_CHECK_FASTER)) score -= 2;
      else if (!AI_RandLessThan(70)) score++;
      if (D.atkAbility === "ABILITY_SERENE_GRACE" && D.defAbility !== "ABILITY_CONTRARY") score++;
      // Quirk: a ShouldLowerSpeed bonus follows a break in the game and never runs.
      break;
    case "EFFECT_SUBSTITUTE":
      if (G.statuses3[battlerDef] & C.STATUS3_PERISH_SONG) score += 3;
      if (G.battleMons[battlerDef].status1 & (C.STATUS1_BURN | C.STATUS1_PSN_ANY)) score++;
      if (HasMoveEffect(battlerDef, "EFFECT_SLEEP")
        || HasMoveEffect(battlerDef, "EFFECT_TOXIC")
        || HasMoveEffect(battlerDef, "EFFECT_POISON")
        || HasMoveEffect(battlerDef, "EFFECT_PARALYZE")
        || HasMoveEffect(battlerDef, "EFFECT_WILL_O_WISP")
        || HasMoveEffect(battlerDef, "EFFECT_CONFUSE")
        || HasMoveEffect(battlerDef, "EFFECT_LEECH_SEED"))
        score += 2;
      // Quirk: operator precedence in the game makes this "+1 when the target has no status2 at all and the AI is
      // above 70% HP" instead of a wrap/escape-prevention check.
      if (G.battleMons[battlerDef].status2 === 0 && GetHealthPercentage(battlerAtk) > 70) score++;
      break;
    case "EFFECT_MIMIC":
      if (GetWhoStrikesFirst(battlerAtk, battlerDef, true) === 0) {
        if (G.lastMoves[battlerDef] !== "MOVE_NONE" && G.lastMoves[battlerDef] !== MOVE_UNAVAILABLE)
          return AI_CheckViability(battlerAtk, battlerDef, G.lastMoves[battlerDef], score);
      }
      break;
    case "EFFECT_LEECH_SEED":
      if (IS_BATTLER_OF_TYPE(battlerDef, "Grass")
        || G.statuses3[battlerDef] & C.STATUS3_LEECHSEED
        || HasMoveEffect(battlerDef, "EFFECT_RAPID_SPIN")
        || D.defAbility === "ABILITY_LIQUID_OOZE"
        || D.defAbility === "ABILITY_MAGIC_GUARD")
        break;
      score += 3;
      if (!HasDamagingMove(battlerDef) || IsBattlerTrapped(battlerDef, false)) score += 2;
      break;
    case "EFFECT_DO_NOTHING":
      break;
    case "EFFECT_TELEPORT":
    case "EFFECT_HIT_ESCAPE":
    case "EFFECT_PARTING_SHOT":
      if (moveEffect === "EFFECT_TELEPORT"
        && (!(G.battleTypeFlags & C.BATTLE_TYPE_TRAINER) || GetBattlerSide(battlerAtk) !== B_SIDE_PLAYER))
        break;
      if (!IsDoubleBattle()) {
        switch (ShouldPivot(battlerAtk, battlerDef, D.defAbility, move, G.ai.movesetIndex)) {
          case 0: // no
            score -= 10;
            break;
          case 1: // maybe
            break;
          case 2: // yes
            score += 7;
            break;
        }
      } else {
        // Doubles: nothing is scored (the game only checks for a usable switch-in).
        if (CountUsablePartyMons(battlerAtk) === 0) break;
      }
      break;
    case "EFFECT_BATON_PASS":
      if (ShouldSwitch() && (G.battleMons[battlerAtk].status2 & C.STATUS2_SUBSTITUTE
        || (G.statuses3[battlerAtk] & (C.STATUS3_ROOTED | C.STATUS3_AQUA_RING | C.STATUS3_MAGNET_RISE | C.STATUS3_POWER_TRICK))
        || AnyStatIsRaised(battlerAtk)))
        score += 5;
      break;
    case "EFFECT_DISABLE":
      if (G.disableStructs[battlerDef].disableTimer === 0
        && (C.B_MENTAL_HERB >= C.GEN_5 && D.defHoldEffect !== "HOLD_EFFECT_MENTAL_HERB")) {
        if (GetWhoStrikesFirst(battlerAtk, battlerDef, true) === 0) {
          if (G.lastMoves[battlerDef] !== "MOVE_NONE" && G.lastMoves[battlerDef] !== MOVE_UNAVAILABLE) {
            if (CanMoveFaintBattler(G.lastMoves[battlerDef], battlerDef, battlerAtk, 1)) score += 2;
          }
        } else if (predictedMove !== "MOVE_NONE" && IS_MOVE_STATUS(predictedMove)) {
          score++;
        }
      }
      break;
    case "EFFECT_ENCORE":
      if (G.disableStructs[battlerDef].encoreTimer === 0
        && (C.B_MENTAL_HERB >= C.GEN_5 && D.defHoldEffect !== "HOLD_EFFECT_MENTAL_HERB")) {
        if (IsEncoreEncouragedEffect(gBattleMoves(G.lastMoves[battlerDef]).effect)) score += 3;
      }
      break;
    case "EFFECT_PAIN_SPLIT": {
      const newHp = toU16(idiv(G.battleMons[battlerAtk].hp + G.battleMons[battlerDef].hp, 2));
      const healthBenchmark = toU16(idiv(G.battleMons[battlerAtk].hp * 12, 10));
      if (newHp > healthBenchmark
        && ShouldAbsorb(battlerAtk, battlerDef, move, G.ai.simulatedDmg[battlerAtk][battlerDef][G.ai.movesetIndex]))
        score += 2;
      break;
    }
    case "EFFECT_SLEEP_TALK":
    case "EFFECT_SNORE":
      if (!IsWakeupTurn(battlerAtk) && G.battleMons[battlerAtk].status1 & C.STATUS1_SLEEP) score += 10;
      break;
    case "EFFECT_LOCK_ON":
      if (HasMoveEffect(battlerAtk, "EFFECT_OHKO"))
        score += 3;
      else if (D.atkAbility === "ABILITY_COMPOUND_EYES"
        && HasMoveWithLowAccuracy(battlerAtk, battlerDef, 80, true, D.atkAbility, D.defAbility, D.atkHoldEffect, D.defHoldEffect))
        score += 3;
      else if (HasMoveWithLowAccuracy(battlerAtk, battlerDef, 85, true, D.atkAbility, D.defAbility, D.atkHoldEffect, D.defHoldEffect))
        score += 3;
      else if (HasMoveWithLowAccuracy(battlerAtk, battlerDef, 90, true, D.atkAbility, D.defAbility, D.atkHoldEffect, D.defHoldEffect))
        score++;
      break;
    case "EFFECT_SPEED_UP_HIT":
      if (D.atkAbility === "ABILITY_SERENE_GRACE" && D.defAbility !== "ABILITY_CONTRARY" && IsAiFaster(AI_CHECK_SLOWER))
        score += 3;
      break;
    case "EFFECT_DESTINY_BOND":
      if (GetWhoStrikesFirst(battlerAtk, battlerDef, true) === 0 && CanTargetFaintAi(battlerDef, battlerAtk)) score += 3;
      break;
    case "EFFECT_SPITE":
      break;
    case "EFFECT_WISH":
    case "EFFECT_HEAL_BELL":
      if (ShouldUseWishAromatherapy(battlerAtk, battlerDef, move)) score += 7;
      break;
    case "EFFECT_THIEF": {
      let canSteal = false;
      if (C.B_TRAINERS_KNOCK_OFF_ITEMS === 1) canSteal = true;
      // Not modelled: Battle Frontier (BATTLE_TYPE_FRONTIER is never set, but the flag is still read).
      if (G.battleTypeFlags & C.BATTLE_TYPE_FRONTIER || GetBattlerSide(battlerAtk) === B_SIDE_PLAYER) canSteal = true;

      if (canSteal && D.atkItem === "ITEM_NONE"
        && D.defItem !== "ITEM_NONE"
        && CanBattlerGetOrLoseItem(battlerDef, D.defItem)
        && CanBattlerGetOrLoseItem(battlerAtk, D.defItem)
        && !HasMoveEffect(battlerAtk, "EFFECT_ACROBATICS")
        && D.defAbility !== "ABILITY_STICKY_HOLD") {
        switch (D.defHoldEffect) {
          case "HOLD_EFFECT_NONE":
            break;
          case "HOLD_EFFECT_CHOICE_BAND":
          case "HOLD_EFFECT_CHOICE_SCARF":
          case "HOLD_EFFECT_CHOICE_SPECS":
            score += 2;
            break;
          case "HOLD_EFFECT_TOXIC_ORB":
            if (ShouldPoisonSelf(battlerAtk, D.atkAbility)) score += 2;
            break;
          case "HOLD_EFFECT_FLAME_ORB":
            if (ShouldBurnSelf(battlerAtk, D.atkAbility)) score += 2;
            break;
          case "HOLD_EFFECT_BLACK_SLUDGE":
            if (IS_BATTLER_OF_TYPE(battlerAtk, "Poison")) score += 2;
            break;
          case "HOLD_EFFECT_IRON_BALL":
            if (HasMoveEffect(battlerAtk, "EFFECT_FLING")) score += 2;
            break;
          case "HOLD_EFFECT_LAGGING_TAIL":
          case "HOLD_EFFECT_STICKY_BARB":
            break;
          default:
            score++;
            break;
        }
      }
      break;
    }
    case "EFFECT_NIGHTMARE":
      if (D.defAbility !== "ABILITY_MAGIC_GUARD"
        && !(G.battleMons[battlerDef].status2 & C.STATUS2_NIGHTMARE)
        && (D.defAbility === "ABILITY_COMATOSE" || G.battleMons[battlerDef].status1 & C.STATUS1_SLEEP)) {
        score += 5;
        if (IsBattlerTrapped(battlerDef, true)) score += 3;
      }
      break;
    case "EFFECT_CURSE":
      if (IS_BATTLER_OF_TYPE(battlerAtk, "Ghost")) {
        if (IsBattlerTrapped(battlerDef, true)) score += 3;
        else score++;
        break;
      } else {
        if (D.atkAbility === "ABILITY_CONTRARY" || D.defAbility === "ABILITY_MAGIC_GUARD") break;
        else if (G.battleMons[battlerAtk].statStages[STAT_ATK] < 8)
          score += 8 - G.battleMons[battlerAtk].statStages[STAT_ATK];
        else if (G.battleMons[battlerAtk].statStages[STAT_SPEED] < 3) break;
        else if (G.battleMons[battlerAtk].statStages[STAT_DEF] < 8)
          score += 8 - G.battleMons[battlerAtk].statStages[STAT_DEF];
      }
      break;
    case "EFFECT_PROTECT":
      if (predictedMove === MOVE_UNAVAILABLE) predictedMove = "MOVE_NONE";
      switch (move) {
        case "MOVE_QUICK_GUARD":
          if (predictedMove !== "MOVE_NONE" && gBattleMoves(predictedMove).priority > 0)
            score = ProtectChecks(battlerAtk, battlerDef, move, predictedMove, score);
          break;
        case "MOVE_WIDE_GUARD":
          if (predictedMove !== "MOVE_NONE"
            && moveTargetBits(predictedMove) & (C.MOVE_TARGET_FOES_AND_ALLY | C.MOVE_TARGET_BOTH)) {
            score = ProtectChecks(battlerAtk, battlerDef, move, predictedMove, score);
          } else if (isDoubleBattle && moveTargetBits(D.partnerMove) & C.MOVE_TARGET_FOES_AND_ALLY) {
            if (D.atkAbility !== "ABILITY_TELEPATHY")
              score = ProtectChecks(battlerAtk, battlerDef, move, predictedMove, score);
          }
          break;
        case "MOVE_CRAFTY_SHIELD":
          if (predictedMove !== "MOVE_NONE" && IS_MOVE_STATUS(predictedMove)
            && !(moveTargetBits(predictedMove) & C.MOVE_TARGET_USER))
            score = ProtectChecks(battlerAtk, battlerDef, move, predictedMove, score);
          break;
        case "MOVE_MAT_BLOCK":
          if (G.disableStructs[battlerAtk].isFirstTurn && predictedMove !== "MOVE_NONE"
            && !IS_MOVE_STATUS(predictedMove) && !(moveTargetBits(predictedMove) & C.MOVE_TARGET_USER))
            score = ProtectChecks(battlerAtk, battlerDef, move, predictedMove, score);
          break;
        default:
          // King's Shield: Aegislash in Blade Forme prefers to go back to Shield Forme.
          if (move === "MOVE_KINGS_SHIELD"
            && D.atkAbility === "ABILITY_STANCE_CHANGE"
            && D.atkSpecies === "SPECIES_AEGISLASH_BLADE"
            && !IsBattlerIncapacitated(battlerDef, D.defAbility)) {
            score += 3;
            break;
          }
          score = ProtectChecks(battlerAtk, battlerDef, move, predictedMove, score);
          break;
      }
      break;
    case "EFFECT_ENDURE":
      if (CanTargetFaintAi(battlerDef, battlerAtk)) {
        if (G.battleMons[battlerAtk].hp > idiv(G.battleMons[battlerAtk].maxHP, 4)
          && IsPinchBerryItemEffect(D.atkHoldEffect)) {
          score += 3;
        } else if (G.battleMons[battlerAtk].hp > 1) {
          if (HasMoveEffect(battlerAtk, "EFFECT_FLAIL") || HasMoveEffect(battlerAtk, "EFFECT_ENDEAVOR")) score += 3;
        }
      }
      break;
    case "EFFECT_SPIKES":
    case "EFFECT_STEALTH_ROCK":
    case "EFFECT_STICKY_WEB":
    case "EFFECT_TOXIC_SPIKES":
      if (D.defAbility === "ABILITY_MAGIC_BOUNCE" || CountUsablePartyMons(battlerDef) === 0) break;
      if (G.disableStructs[battlerAtk].isFirstTurn) score += 2;
      break;
    case "EFFECT_FORESIGHT":
      if (D.atkAbility === "ABILITY_SCRAPPY") break;
      else if (G.battleMons[battlerDef].statStages[STAT_EVASION] > DEFAULT_STAT_STAGE
        || (IS_BATTLER_OF_TYPE(battlerDef, "Ghost")
          && (HasMoveWithType(battlerAtk, "Normal") || HasMoveWithType(battlerAtk, "Fighting"))))
        score += 2;
      break;
    case "EFFECT_MIRACLE_EYE":
      if (G.battleMons[battlerDef].statStages[STAT_EVASION] > DEFAULT_STAT_STAGE
        || (IS_BATTLER_OF_TYPE(battlerDef, "Dark") && HasMoveWithType(battlerAtk, "Psychic")))
        score += 2;
      break;
    case "EFFECT_PERISH_SONG":
      if (IsBattlerTrapped(battlerDef, true)) score += 3;
      break;
    case "EFFECT_SANDSTORM":
      // Quirk: the hold effect is passed as the ability (see holdEffectAsSandAbility).
      if (ShouldSetSandstorm(battlerAtk, holdEffectAsSandAbility(D.atkHoldEffect), D.atkHoldEffect)) {
        score++;
        if (D.atkHoldEffect === "HOLD_EFFECT_SMOOTH_ROCK") score++;
        if (HasMoveEffect(battlerDef, "EFFECT_MORNING_SUN")
          || HasMoveEffect(battlerDef, "EFFECT_SYNTHESIS")
          || HasMoveEffect(battlerDef, "EFFECT_MOONLIGHT"))
          score += 2;
      }
      break;
    case "EFFECT_HAIL":
      if (ShouldSetHail(battlerAtk, D.atkAbility, D.atkHoldEffect)) {
        if ((HasMoveEffect(battlerAtk, "EFFECT_AURORA_VEIL") || HasMoveEffect(D.battlerAtkPartner, "EFFECT_AURORA_VEIL"))
          && ShouldSetScreen(battlerAtk, battlerDef, "EFFECT_AURORA_VEIL"))
          score += 3;
        score++;
        if (D.atkHoldEffect === "HOLD_EFFECT_ICY_ROCK") score++;
        if (HasMoveEffect(battlerDef, "EFFECT_MORNING_SUN")
          || HasMoveEffect(battlerDef, "EFFECT_SYNTHESIS")
          || HasMoveEffect(battlerDef, "EFFECT_MOONLIGHT"))
          score += 2;
      }
      break;
    case "EFFECT_RAIN_DANCE":
      if (ShouldSetRain(battlerAtk, D.atkAbility, D.atkHoldEffect)) {
        score++;
        if (D.atkHoldEffect === "HOLD_EFFECT_DAMP_ROCK") score++;
        if (HasMoveEffect(battlerDef, "EFFECT_MORNING_SUN")
          || HasMoveEffect(battlerDef, "EFFECT_SYNTHESIS")
          || HasMoveEffect(battlerDef, "EFFECT_MOONLIGHT"))
          score += 2;
        if (HasMoveWithType(battlerDef, "Fire") || HasMoveWithType(D.battlerDefPartner, "Fire")) score++;
      }
      break;
    case "EFFECT_SUNNY_DAY":
      if (ShouldSetSun(battlerAtk, D.atkAbility, D.atkHoldEffect)) {
        score++;
        if (D.atkHoldEffect === "HOLD_EFFECT_HEAT_ROCK") score++;
        if (HasMoveWithType(battlerDef, "Water") || HasMoveWithType(D.battlerDefPartner, "Water")) score++;
        if (HasMoveEffect(battlerDef, "EFFECT_THUNDER") || HasMoveEffect(D.battlerDefPartner, "EFFECT_THUNDER")) score++;
      }
      break;
    case "EFFECT_ATTACK_UP_HIT":
      if (D.atkAbility === "ABILITY_SERENE_GRACE")
        score = IncreaseStatUpScore(battlerAtk, battlerDef, STAT_ATK, score);
      break;
    case "EFFECT_FELL_STINGER":
      if (G.battleMons[battlerAtk].statStages[STAT_ATK] < MAX_STAT_STAGE
        && D.atkAbility !== "ABILITY_CONTRARY"
        && CanIndexMoveFaintTarget(battlerAtk, battlerDef, G.ai.movesetIndex, 0)) {
        if (GetWhoStrikesFirst(battlerAtk, battlerDef, true) === 0) score += 9;
        else score += 3;
      }
      break;
    case "EFFECT_BELLY_DRUM":
      if (!CanTargetFaintAi(battlerDef, battlerAtk) && HasMoveWithSplit(battlerAtk, "SPLIT_PHYSICAL")
        && D.atkAbility !== "ABILITY_CONTRARY")
        score += MAX_STAT_STAGE - G.battleMons[battlerAtk].statStages[STAT_ATK];
      break;
    case "EFFECT_PSYCH_UP":
    case "EFFECT_SPECTRAL_THIEF":
      for (i = STAT_ATK; i < NUM_BATTLE_STATS; i++) {
        if (G.battleMons[battlerDef].statStages[i] > G.battleMons[battlerAtk].statStages[i]) {
          switch (i) {
            case STAT_ATK:
              if (HasMoveWithSplit(battlerAtk, "SPLIT_PHYSICAL")) score++;
              break;
            case STAT_SPATK:
              if (HasMoveWithSplit(battlerAtk, "SPLIT_SPECIAL")) score++;
              break;
            case STAT_ACC:
            case STAT_EVASION:
            case STAT_SPEED:
              score++;
              break;
            case STAT_DEF:
            case STAT_SPDEF:
              if (G.ai.aiFlags & C.AI_FLAG_STALL) score++;
              break;
          }
        }
      }
      break;
    case "EFFECT_SEMI_INVULNERABLE":
      score++;
      if (predictedMove !== "MOVE_NONE" && !isDoubleBattle) {
        if (GetWhoStrikesFirst(battlerAtk, battlerDef, true) === 0) {
          if (gBattleMoves(predictedMove).effect === "EFFECT_EXPLOSION"
            || gBattleMoves(predictedMove).effect === "EFFECT_PROTECT")
            score += 3;
        } else if (gBattleMoves(predictedMove).effect === "EFFECT_SEMI_INVULNERABLE"
          && !(G.statuses3[battlerDef] & C.STATUS3_SEMI_INVULNERABLE)) {
          score += 3;
        }
      }
      break;
    case "EFFECT_DEFENSE_CURL":
      if (HasMoveEffect(battlerAtk, "EFFECT_ROLLOUT") && !(G.battleMons[battlerAtk].status2 & C.STATUS2_DEFENSE_CURL))
        score++;
      score = IncreaseStatUpScore(battlerAtk, battlerDef, STAT_DEF, score);
      break;
    case "EFFECT_FAKE_OUT":
      if (move === "MOVE_FAKE_OUT" && ShouldFakeOut(battlerAtk, battlerDef, move)) score += 8;
      break;
    case "EFFECT_STOCKPILE":
      if (D.atkAbility === "ABILITY_CONTRARY") break;
      if (HasMoveEffect(battlerAtk, "EFFECT_SWALLOW") || HasMoveEffect(battlerAtk, "EFFECT_SPIT_UP")) score += 2;
      score = IncreaseStatUpScore(battlerAtk, battlerDef, STAT_DEF, score);
      score = IncreaseStatUpScore(battlerAtk, battlerDef, STAT_SPDEF, score);
      break;
    case "EFFECT_SPIT_UP":
      if (G.disableStructs[battlerAtk].stockpileCounter >= 2) score++;
      break;
    case "EFFECT_ROLLOUT":
      if (G.battleMons[battlerAtk].status2 & C.STATUS2_DEFENSE_CURL) score += 8;
      break;
    case "EFFECT_SWAGGER":
      if (HasMoveEffect(battlerAtk, "EFFECT_FOUL_PLAY")
        || HasMoveEffect(battlerAtk, "EFFECT_PSYCH_UP")
        || HasMoveEffect(battlerAtk, "EFFECT_SPECTRAL_THIEF"))
        score++;
      if (D.defAbility === "ABILITY_CONTRARY") score += 2;
      score = IncreaseConfusionScore(battlerAtk, battlerDef, move, score);
      break;
    case "EFFECT_FLATTER":
      if (HasMoveEffect(battlerAtk, "EFFECT_PSYCH_UP") || HasMoveEffect(battlerAtk, "EFFECT_SPECTRAL_THIEF")) score += 2;
      if (D.defAbility === "ABILITY_CONTRARY") score += 2;
      score = IncreaseConfusionScore(battlerAtk, battlerDef, move, score);
      break;
    case "EFFECT_FURY_CUTTER":
      if (!isDoubleBattle && D.atkHoldEffect === "HOLD_EFFECT_METRONOME") score += 3;
      break;
    case "EFFECT_ATTRACT":
      if (!isDoubleBattle && BattlerWillFaintFromSecondaryDamage(battlerDef, D.defAbility)
        && GetWhoStrikesFirst(battlerAtk, battlerDef, true) === 1)
        break;
      if (G.battleMons[battlerDef].status1 & C.STATUS1_ANY
        || (G.battleMons[battlerDef].status2 & C.STATUS2_CONFUSION)
        || IsBattlerTrapped(battlerDef, true))
        score += 2;
      else
        score++;
      break;
    case "EFFECT_SAFEGUARD":
      if (!(G.fieldStatuses & C.STATUS_FIELD_MISTY_TERRAIN) || !IsBattlerGrounded(battlerAtk)) score++;
      break;
    case "EFFECT_PURSUIT":
      break;
    case "EFFECT_RAPID_SPIN":
    case "EFFECT_DEFOG":
      if (moveEffect === "EFFECT_RAPID_SPIN")
        score = IncreaseStatUpScore(battlerAtk, battlerDef, STAT_SPEED, score); // falls through to Defog
      if (G.sideStatuses[GetBattlerSide(battlerAtk)] & C.SIDE_STATUS_HAZARDS_ANY && CountUsablePartyMons(battlerAtk) !== 0) {
        score += 3;
        break;
      }
      switch (move) {
        case "MOVE_DEFOG":
          if (G.sideStatuses[GetBattlerSide(battlerDef)]
            & (C.SIDE_STATUS_SCREEN_ANY | C.SIDE_STATUS_SAFEGUARD | C.SIDE_STATUS_MIST)) {
            score += 3;
          } else if (!(G.sideStatuses[GetBattlerSide(battlerDef)] & C.SIDE_STATUS_SPIKES)) {
            if (isDoubleBattle) {
              if (IsHazardMoveEffect(gBattleMoves(D.partnerMove).effect)
                && GetWhoStrikesFirst(battlerAtk, D.battlerAtkPartner, true) === 1)
                break;
            }
            if (ShouldLowerEvasion(battlerAtk, battlerDef, D.defAbility)) {
              if (G.battleMons[battlerDef].statStages[STAT_EVASION] > 7
                || HasMoveWithLowAccuracy(battlerAtk, battlerDef, 90, true, D.atkAbility, D.defAbility, D.atkHoldEffect, D.defHoldEffect))
                score += 2;
              else
                score++;
            }
          }
          break;
        case "MOVE_RAPID_SPIN":
          if (G.statuses3[battlerAtk] & C.STATUS3_LEECHSEED || G.battleMons[battlerAtk].status2 & C.STATUS2_WRAPPED)
            score += 3;
          break;
      }
      break;
    case "EFFECT_TORMENT":
      break;
    case "EFFECT_WILL_O_WISP":
      score = IncreaseBurnScore(battlerAtk, battlerDef, move, score);
      break;
    case "EFFECT_FOLLOW_ME":
      if (isDoubleBattle
        && move !== "MOVE_SPOTLIGHT"
        && !IsBattlerIncapacitated(battlerDef, D.defAbility)
        && (move !== "MOVE_RAGE_POWDER" || IsAffectedByPowder(battlerDef, D.defAbility, D.defHoldEffect))
        && IsBattlerAlive(D.battlerAtkPartner)) {
        const predictedMoveOnPartner = G.lastMoves[D.battlerAtkPartner];
        if (predictedMoveOnPartner !== "MOVE_NONE" && !IS_MOVE_STATUS(predictedMoveOnPartner)) score += 3;
      }
      break;
    case "EFFECT_NATURE_POWER":
      return AI_CheckViability(battlerAtk, battlerDef, GetNaturePowerMove(), score);
    case "EFFECT_CHARGE":
      if (HasDamagingMoveOfType(battlerAtk, "Electric")) score += 2;
      score = IncreaseStatUpScore(battlerAtk, battlerDef, STAT_SPDEF, score);
      break;
    case "EFFECT_TAUNT":
      if (IS_MOVE_STATUS(predictedMove)) score += 3;
      else if (HasMoveWithSplit(battlerDef, "SPLIT_STATUS")) score += 2;
      break;
    case "EFFECT_TRICK":
    case "EFFECT_BESTOW":
      switch (D.atkHoldEffect) {
        case "HOLD_EFFECT_CHOICE_SCARF":
          score += 2;
          break;
        case "HOLD_EFFECT_CHOICE_BAND":
          if (!HasMoveWithSplit(battlerDef, "SPLIT_PHYSICAL")) score += 2;
          break;
        case "HOLD_EFFECT_CHOICE_SPECS":
          if (!HasMoveWithSplit(battlerDef, "SPLIT_SPECIAL")) score += 2;
          break;
        case "HOLD_EFFECT_TOXIC_ORB":
          if (!ShouldPoisonSelf(battlerAtk, D.atkAbility)) score += 2;
          break;
        case "HOLD_EFFECT_FLAME_ORB":
          if (!ShouldBurnSelf(battlerAtk, D.atkAbility) && AI_CanBeBurned(battlerAtk, D.defAbility)) score += 2;
          break;
        case "HOLD_EFFECT_BLACK_SLUDGE":
          if (!IS_BATTLER_OF_TYPE(battlerDef, "Poison") && D.defAbility !== "ABILITY_MAGIC_GUARD") score += 3;
          break;
        case "HOLD_EFFECT_IRON_BALL":
          if (!HasMoveEffect(battlerDef, "EFFECT_FLING") || !IsBattlerGrounded(battlerDef)) score += 2;
          break;
        case "HOLD_EFFECT_LAGGING_TAIL":
        case "HOLD_EFFECT_STICKY_BARB":
          score += 3;
          break;
        case "HOLD_EFFECT_UTILITY_UMBRELLA":
          if (D.atkAbility !== "ABILITY_SOLAR_POWER" && D.atkAbility !== "ABILITY_DRY_SKIN" && AI_WeatherHasEffect()) {
            switch (D.defAbility) {
              case "ABILITY_SWIFT_SWIM":
                if (G.battleWeather & C.WEATHER_RAIN_ANY) score += 3;
                break;
              case "ABILITY_CHLOROPHYLL":
              case "ABILITY_FLOWER_GIFT":
                if (G.battleWeather & C.WEATHER_SUN_ANY) score += 3;
                break;
            }
          }
          break;
        case "HOLD_EFFECT_EJECT_BUTTON":
          if (HasDamagingMove(battlerAtk)
            || (isDoubleBattle && IsBattlerAlive(D.battlerAtkPartner) && HasDamagingMove(D.battlerAtkPartner)))
            score += 2;
          break;
        default:
          // Holding nothing (or something else): what would we get by taking theirs?
          if (move !== "MOVE_BESTOW" && D.atkItem === "ITEM_NONE") {
            switch (D.defHoldEffect) {
              case "HOLD_EFFECT_CHOICE_BAND":
                break;
              case "HOLD_EFFECT_TOXIC_ORB":
                if (ShouldPoisonSelf(battlerAtk, D.atkAbility)) score += 2;
                break;
              case "HOLD_EFFECT_FLAME_ORB":
                if (ShouldBurnSelf(battlerAtk, D.atkAbility)) score += 2;
                break;
              case "HOLD_EFFECT_BLACK_SLUDGE":
                if (IS_BATTLER_OF_TYPE(battlerAtk, "Poison") || D.atkAbility === "ABILITY_MAGIC_GUARD") score += 3;
                break;
              case "HOLD_EFFECT_IRON_BALL":
                if (HasMoveEffect(battlerAtk, "EFFECT_FLING")) score += 2;
                break;
              case "HOLD_EFFECT_LAGGING_TAIL":
              case "HOLD_EFFECT_STICKY_BARB":
                break;
              default:
                score++;
                break;
            }
          }
      }
      break;
    case "EFFECT_ROLE_PLAY":
      if (!IsRolePlayBannedAbilityAtk(D.atkAbility)
        && !IsRolePlayBannedAbility(D.defAbility)
        && !IsAbilityOfRating(D.atkAbility, 5)
        && IsAbilityOfRating(D.defAbility, 5))
        score += 2;
      break;
    case "EFFECT_INGRAIN":
      if (D.atkHoldEffect === "HOLD_EFFECT_BIG_ROOT") score += 3;
      else score++;
      break;
    case "EFFECT_SUPERPOWER":
    case "EFFECT_OVERHEAT":
      if (D.atkAbility === "ABILITY_CONTRARY") score += 10;
      break;
    case "EFFECT_MAGIC_COAT":
      if (IS_MOVE_STATUS(predictedMove)
        && moveTargetBits(predictedMove) & (C.MOVE_TARGET_SELECTED | C.MOVE_TARGET_OPPONENTS_FIELD | C.MOVE_TARGET_BOTH))
        score += 3;
      break;
    case "EFFECT_RECYCLE":
      if (GetUsedHeldItem(battlerAtk) !== "ITEM_NONE") score++;
      if (IsRecycleEncouragedItem(GetUsedHeldItem(battlerAtk))) score++;
      if (D.atkAbility === "ABILITY_RIPEN") {
        const item = GetUsedHeldItem(battlerAtk);
        const param = ItemId_GetHoldEffectParam(item);
        // TODO(port): a hold-effect param of 0 divides by zero in the game; we use 0.
        const toHeal = toU16(param === 10 ? 10 : param === 0 ? 0 : idiv(G.battleMons[battlerAtk].maxHP, param));
        if (IsStatBoostingBerry(item) && atkHpPercent > 60)
          score++;
        else if (ShouldRestoreHpBerry(battlerAtk, item) && !CanAIFaintTarget(battlerAtk, battlerDef, 0)
          && ((GetWhoStrikesFirst(battlerAtk, battlerDef, true) === 0 && CanTargetFaintAiWithMod(battlerDef, battlerAtk, 0, 0))
            || !CanTargetFaintAiWithMod(battlerDef, battlerAtk, toHeal, 0)))
          score++;
      }
      break;
    case "EFFECT_BRICK_BREAK":
      if (G.sideStatuses[GetBattlerSide(battlerDef)] & C.SIDE_STATUS_REFLECT) score++;
      if (G.sideStatuses[GetBattlerSide(battlerDef)] & C.SIDE_STATUS_LIGHTSCREEN) score++;
      if (G.sideStatuses[GetBattlerSide(battlerDef)] & C.SIDE_STATUS_AURORA_VEIL) score++;
      break;
    case "EFFECT_KNOCK_OFF":
      if (CanKnockOffItem(battlerDef, D.defItem)) {
        switch (D.defHoldEffect) {
          case "HOLD_EFFECT_IRON_BALL":
            if (HasMoveEffect(battlerDef, "EFFECT_FLING")) score += 4;
            break;
          case "HOLD_EFFECT_LAGGING_TAIL":
          case "HOLD_EFFECT_STICKY_BARB":
            break;
          default:
            score += 3;
            break;
        }
      }
      break;
    case "EFFECT_SKILL_SWAP":
      if (GetAbilityRating(D.defAbility) > GetAbilityRating(D.atkAbility)) score++;
      break;
    case "EFFECT_WORRY_SEED":
    case "EFFECT_GASTRO_ACID":
    case "EFFECT_SIMPLE_BEAM":
      if (IsAbilityOfRating(D.defAbility, 5)) score += 2;
      break;
    case "EFFECT_ENTRAINMENT":
      if (IsAbilityOfRating(D.defAbility, 5) || GetAbilityRating(D.atkAbility) <= 0) {
        if (D.defAbility !== D.atkAbility && !(G.statuses3[battlerDef] & C.STATUS3_GASTRO_ACID)) score += 2;
      }
      break;
    case "EFFECT_IMPRISON":
      if (predictedMove !== "MOVE_NONE" && HasMove(battlerAtk, predictedMove)) score += 3;
      else if (G.disableStructs[battlerAtk].isFirstTurn === 0) score++;
      break;
    case "EFFECT_REFRESH":
      if (G.battleMons[battlerAtk].status1 & C.STATUS1_ANY) score += 2;
      break;
    case "EFFECT_PSYCHO_SHIFT":
      if (G.battleMons[battlerAtk].status1 & C.STATUS1_PSN_ANY)
        score = IncreasePoisonScore(battlerAtk, battlerDef, move, score);
      else if (G.battleMons[battlerAtk].status1 & C.STATUS1_BURN)
        score = IncreaseBurnScore(battlerAtk, battlerDef, move, score);
      else if (G.battleMons[battlerAtk].status1 & C.STATUS1_PARALYSIS)
        score = IncreaseParalyzeScore(battlerAtk, battlerDef, move, score);
      else if (G.battleMons[battlerAtk].status1 & C.STATUS1_SLEEP)
        score = IncreaseSleepScore(battlerAtk, battlerDef, move, score);
      break;
    case "EFFECT_GRUDGE":
      break;
    case "EFFECT_SNATCH":
      if (predictedMove !== "MOVE_NONE" && moveHasFlag(predictedMove, "FLAG_SNATCH_AFFECTED")) score += 3;
      break;
    case "EFFECT_MUD_SPORT":
      if (!HasMoveWithType(battlerAtk, "Electric") && HasMoveWithType(battlerDef, "Electric")) score++;
      break;
    case "EFFECT_WATER_SPORT":
      if (!HasMoveWithType(battlerAtk, "Fire") && HasMoveWithType(battlerDef, "Fire")) score++;
      break;
    case "EFFECT_TICKLE":
      if (G.battleMons[battlerDef].statStages[STAT_DEF] > 4 && HasMoveWithSplit(battlerAtk, "SPLIT_PHYSICAL")
        && D.defAbility !== "ABILITY_CONTRARY" && ShouldLowerDefense(battlerAtk, battlerDef, D.defAbility))
        score += 2;
      else if (ShouldLowerAttack(battlerAtk, battlerDef, D.defAbility))
        score += 2;
      break;
    case "EFFECT_COSMIC_POWER":
      score = IncreaseStatUpScore(battlerAtk, battlerDef, STAT_DEF, score);
      score = IncreaseStatUpScore(battlerAtk, battlerDef, STAT_SPDEF, score);
      break;
    case "EFFECT_BULK_UP":
      score = IncreaseStatUpScore(battlerAtk, battlerDef, STAT_ATK, score);
      score = IncreaseStatUpScore(battlerAtk, battlerDef, STAT_DEF, score);
      break;
    case "EFFECT_CALM_MIND":
      score = IncreaseStatUpScore(battlerAtk, battlerDef, STAT_SPATK, score);
      score = IncreaseStatUpScore(battlerAtk, battlerDef, STAT_SPDEF, score);
      break;
    case "EFFECT_GEOMANCY":
    case "EFFECT_QUIVER_DANCE":
      if (moveEffect === "EFFECT_GEOMANCY" && D.atkHoldEffect === "HOLD_EFFECT_POWER_HERB") score += 3;
      score = IncreaseStatUpScore(battlerAtk, battlerDef, STAT_SPEED, score);
      score = IncreaseStatUpScore(battlerAtk, battlerDef, STAT_SPATK, score);
      score = IncreaseStatUpScore(battlerAtk, battlerDef, STAT_SPDEF, score);
      break;
    case "EFFECT_SHELL_SMASH":
      if (D.atkHoldEffect === "HOLD_EFFECT_RESTORE_STATS") score += 3;
      score = IncreaseStatUpScore(battlerAtk, battlerDef, STAT_SPEED, score);
      score = IncreaseStatUpScore(battlerAtk, battlerDef, STAT_SPATK, score);
      score = IncreaseStatUpScore(battlerAtk, battlerDef, STAT_ATK, score);
      break;
    case "EFFECT_DRAGON_DANCE":
    case "EFFECT_SHIFT_GEAR":
      score = IncreaseStatUpScore(battlerAtk, battlerDef, STAT_SPEED, score);
      score = IncreaseStatUpScore(battlerAtk, battlerDef, STAT_ATK, score);
      break;
    case "EFFECT_GUARD_SWAP": {
      const d = G.battleMons[battlerDef].statStages, a = G.battleMons[battlerAtk].statStages;
      if (d[STAT_DEF] > a[STAT_DEF] && d[STAT_SPDEF] >= a[STAT_SPDEF]) score++;
      else if (d[STAT_SPDEF] > a[STAT_SPDEF] && d[STAT_DEF] >= a[STAT_DEF]) score++;
      break;
    }
    case "EFFECT_POWER_SWAP": {
      const d = G.battleMons[battlerDef].statStages, a = G.battleMons[battlerAtk].statStages;
      if (d[STAT_ATK] > a[STAT_ATK] && d[STAT_SPATK] >= a[STAT_SPATK]) score++;
      else if (d[STAT_SPATK] > a[STAT_SPATK] && d[STAT_ATK] >= a[STAT_ATK]) score++;
      break;
    }
    case "EFFECT_POWER_TRICK":
      if (!(G.statuses3[battlerAtk] & C.STATUS3_POWER_TRICK)) {
        if (G.battleMons[battlerAtk].defense > G.battleMons[battlerAtk].attack && HasMoveWithSplit(battlerAtk, "SPLIT_PHYSICAL"))
          score += 2;
        break;
      }
      break;
    case "EFFECT_HEART_SWAP": {
      let hasHigherStat = false;
      for (i = STAT_ATK; i < NUM_BATTLE_STATS; i++) {
        if (G.battleMons[battlerDef].statStages[i] < G.battleMons[battlerAtk].statStages[i]) break;
        if (G.battleMons[battlerDef].statStages[i] > G.battleMons[battlerAtk].statStages[i]) hasHigherStat = true;
      }
      if (hasHigherStat && i === NUM_BATTLE_STATS) score++;
      break;
    }
    case "EFFECT_SPEED_SWAP":
      if (G.battleMons[battlerDef].speed > G.battleMons[battlerAtk].speed) score += 3;
      break;
    case "EFFECT_GUARD_SPLIT": {
      const atk = G.battleMons[battlerAtk], def = G.battleMons[battlerDef];
      const newDefense = toU16(idiv(atk.defense + def.defense, 2));
      const newSpDef = toU16(idiv(atk.spDefense + def.spDefense, 2));
      if ((newDefense > atk.defense && newSpDef >= atk.spDefense) || (newSpDef > atk.spDefense && newDefense >= atk.defense))
        score++;
      break;
    }
    case "EFFECT_POWER_SPLIT": {
      const atk = G.battleMons[battlerAtk], def = G.battleMons[battlerDef];
      const newAttack = toU16(idiv(atk.attack + def.attack, 2));
      const newSpAtk = toU16(idiv(atk.spAttack + def.spAttack, 2));
      if ((newAttack > atk.attack && newSpAtk >= atk.spAttack) || (newSpAtk > atk.spAttack && newAttack >= atk.attack))
        score++;
      break;
    }
    case "EFFECT_BUG_BITE":
      if (G.battleMons[battlerDef].status2 & C.STATUS2_SUBSTITUTE || D.defAbility === "ABILITY_STICKY_HOLD") break;
      else if (ItemId_GetPocket(D.defItem) === "POCKET_BERRIES") score += 3;
      break;
    case "EFFECT_INCINERATE":
      if (G.battleMons[battlerDef].status2 & C.STATUS2_SUBSTITUTE || D.defAbility === "ABILITY_STICKY_HOLD") break;
      else if (ItemId_GetPocket(D.defItem) === "POCKET_BERRIES" || D.defHoldEffect === "HOLD_EFFECT_GEMS") score += 3;
      break;
    case "EFFECT_SMACK_DOWN":
      if (!IsBattlerGrounded(battlerDef)) score += 3;
      break;
    case "EFFECT_RELIC_SONG":
      if (D.atkSpecies === "SPECIES_MELOETTA" && G.battleMons[battlerDef].defense < G.battleMons[battlerDef].spDefense)
        score += 3;
      else if (D.atkSpecies === "SPECIES_MELOETTA_PIROUETTE"
        && G.battleMons[battlerDef].spDefense < G.battleMons[battlerDef].defense)
        score += 3;
      break;
    case "EFFECT_ELECTRIC_TERRAIN":
    case "EFFECT_MISTY_TERRAIN":
    case "EFFECT_GRASSY_TERRAIN":
    case "EFFECT_PSYCHIC_TERRAIN":
      if ((moveEffect === "EFFECT_ELECTRIC_TERRAIN" || moveEffect === "EFFECT_MISTY_TERRAIN")
        && G.statuses3[battlerAtk] & C.STATUS3_YAWN && IsBattlerGrounded(battlerAtk))
        score += 10;
      score += 2;
      if (D.atkHoldEffect === "HOLD_EFFECT_TERRAIN_EXTENDER") score += 2;
      break;
    case "EFFECT_PLEDGE":
      if (isDoubleBattle) {
        if (HasMoveEffect(D.battlerAtkPartner, "EFFECT_PLEDGE")) score += 3;
      }
      break;
    case "EFFECT_TRICK_ROOM":
      if (!(G.fieldStatuses & C.STATUS_FIELD_TRICK_ROOM)
        && GetBattlerSideSpeedAverage(battlerAtk) < GetBattlerSideSpeedAverage(battlerDef))
        score += 5;
      else if ((G.fieldStatuses & C.STATUS_FIELD_TRICK_ROOM)
        && GetBattlerSideSpeedAverage(battlerAtk) >= GetBattlerSideSpeedAverage(battlerDef))
        score += 5;
      break;
    case "EFFECT_MAGIC_ROOM":
      score++;
      if (D.atkHoldEffect === "HOLD_EFFECT_NONE" && D.defHoldEffect !== "HOLD_EFFECT_NONE") score++;
      if (isDoubleBattle && D.atkPartnerHoldEffect === "HOLD_EFFECT_NONE" && D.defPartnerHoldEffect !== "HOLD_EFFECT_NONE")
        score++;
      break;
    case "EFFECT_WONDER_ROOM":
      if ((HasMoveWithSplit(battlerDef, "SPLIT_PHYSICAL") && G.battleMons[battlerAtk].defense < G.battleMons[battlerAtk].spDefense)
        || (HasMoveWithSplit(battlerDef, "SPLIT_SPECIAL") && G.battleMons[battlerAtk].spDefense < G.battleMons[battlerAtk].defense))
        score += 2;
      break;
    case "EFFECT_GRAVITY":
      if (!(G.fieldStatuses & C.STATUS_FIELD_GRAVITY)) {
        if (HasSleepMoveWithLowAccuracy(battlerAtk, battlerDef))
          score = IncreaseSleepScore(battlerAtk, battlerDef, move, score);
        else if (HasMoveWithLowAccuracy(battlerAtk, battlerDef, 90, false, D.atkAbility, D.defAbility, D.atkHoldEffect, D.defHoldEffect))
          score += 2;
        else
          score++;
      }
      break;
    case "EFFECT_ION_DELUGE":
      if ((D.atkAbility === "ABILITY_VOLT_ABSORB"
        || D.atkAbility === "ABILITY_MOTOR_DRIVE"
        || D.atkAbility === "ABILITY_LIGHTNING_ROD")
        && gBattleMoves(predictedMove).type === "Normal")
        score += 2;
      break;
    case "EFFECT_FLING":
      break;
    case "EFFECT_FEINT":
      if (gBattleMoves(predictedMove).effect === "EFFECT_PROTECT") score += 3;
      break;
    case "EFFECT_EMBARGO":
      if (D.defHoldEffect !== "HOLD_EFFECT_NONE") score++;
      break;
    case "EFFECT_POWDER":
      if (predictedMove !== "MOVE_NONE" && !IS_MOVE_STATUS(predictedMove) && gBattleMoves(predictedMove).type === "Fire")
        score += 3;
      break;
    case "EFFECT_TELEKINESIS":
      if (HasMoveWithLowAccuracy(battlerAtk, battlerDef, 90, false, D.atkAbility, D.defAbility, D.atkHoldEffect, D.defHoldEffect)
        || !IsBattlerGrounded(battlerDef))
        score++;
      break;
    case "EFFECT_THROAT_CHOP":
      if (predictedMove !== "MOVE_NONE" && moveHasFlag(predictedMove, "FLAG_SOUND")
        && GetWhoStrikesFirst(battlerAtk, battlerDef, true) === 0)
        score += 3;
      else if (TestMoveFlagsInMoveset(battlerDef, "FLAG_SOUND"))
        score += 3;
      break;
    case "EFFECT_HEAL_BLOCK":
      if (GetWhoStrikesFirst(battlerAtk, battlerDef, true) === 0 && predictedMove !== "MOVE_NONE"
        && IsHealingMoveEffect(gBattleMoves(predictedMove).effect))
        score += 3;
      else if (HasHealingEffect(battlerDef) || D.defHoldEffect === "HOLD_EFFECT_LEFTOVERS"
        || (D.defHoldEffect === "HOLD_EFFECT_BLACK_SLUDGE" && IS_BATTLER_OF_TYPE(battlerDef, "Poison")))
        score += 2;
      break;
    case "EFFECT_SOAK":
      if (HasMoveWithType(battlerAtk, "Electric") || HasMoveWithType(battlerAtk, "Grass")
        || HasMoveEffect(battlerAtk, "EFFECT_FREEZE_DRY"))
        score += 2;
      break;
    case "EFFECT_THIRD_TYPE":
      if (D.defAbility === "ABILITY_WONDER_GUARD") score += 2;
      break;
    case "EFFECT_ELECTRIFY":
      if (predictedMove !== "MOVE_NONE" && gBattleMoves(predictedMove).type === "Normal"
        && (D.atkAbility === "ABILITY_VOLT_ABSORB"
          || D.atkAbility === "ABILITY_MOTOR_DRIVE"
          || D.atkAbility === "ABILITY_LIGHTNING_ROD"))
        score += 3;
      break;
    case "EFFECT_TOPSY_TURVY":
      if (CountPositiveStatStages(battlerDef) > CountNegativeStatStages(battlerDef)) score++;
      break;
    case "EFFECT_FAIRY_LOCK":
      if (!IsBattlerTrapped(battlerDef, true)) {
        if (ShouldTrap(battlerAtk, battlerDef, move)) score += 8;
      }
      break;
    case "EFFECT_QUASH":
      if (isDoubleBattle && GetWhoStrikesFirst(D.battlerAtkPartner, battlerDef, true) === 1) score++;
      break;
    case "EFFECT_TAILWIND":
      if (GetBattlerSideSpeedAverage(battlerAtk) < GetBattlerSideSpeedAverage(battlerDef)) score += 2;
      break;
    case "EFFECT_LUCKY_CHANT":
      if (!isDoubleBattle) {
        score++;
      } else {
        if (CountUsablePartyMons(battlerDef) > 0) score += 8;
      }
      break;
    case "EFFECT_MAGNET_RISE":
      if (IsBattlerGrounded(battlerAtk) && HasDamagingMoveOfType(battlerDef, "Electric")
        && !(AI_GetTypeEffectiveness("MOVE_EARTHQUAKE", battlerDef, battlerAtk) === C.AI_EFFECTIVENESS_x0)) {
        if (GetWhoStrikesFirst(battlerAtk, battlerDef, true) === 0) {
          if (gBattleMoves(predictedMove).type === "Ground") score += 3;
          break;
        } else {
          if (HasDamagingMoveOfType(battlerDef, "Ground")) score += 2;
          break;
        }
      }
      break;
    case "EFFECT_CAMOUFLAGE":
      if (predictedMove !== "MOVE_NONE" && GetWhoStrikesFirst(battlerAtk, battlerDef, true) === 0
        && !IS_MOVE_STATUS(move) && AI_GetTypeEffectiveness(predictedMove, battlerDef, battlerAtk) !== C.AI_EFFECTIVENESS_x0)
        score++;
      break;
    case "EFFECT_FLAME_BURST":
      if (isDoubleBattle) {
        if (IsBattlerAlive(D.battlerDefPartner)
          && GetHealthPercentage(D.battlerDefPartner) < 12
          && D.defPartnerAbility !== "ABILITY_MAGIC_GUARD"
          && !IS_BATTLER_OF_TYPE(D.battlerDefPartner, "Fire"))
          score++;
      }
      break;
    case "EFFECT_TOXIC_THREAD":
      score = IncreasePoisonScore(battlerAtk, battlerDef, move, score);
      score = IncreaseStatUpScore(battlerAtk, battlerDef, STAT_SPEED, score);
      break;
    case "EFFECT_TWO_TURNS_ATTACK":
    case "EFFECT_SKULL_BASH":
      if (D.atkHoldEffect === "HOLD_EFFECT_POWER_HERB") score += 2;
      break;
    case "EFFECT_SOLARBEAM":
      if (D.atkHoldEffect === "HOLD_EFFECT_POWER_HERB" || D.atkAbility === "ABILITY_CHLOROPLAST") score += 2;
      break;
    case "EFFECT_COUNTER":
      if (!IsBattlerIncapacitated(battlerDef, D.defAbility) && predictedMove !== "MOVE_NONE") {
        if (G.disableStructs[battlerDef].tauntTimer !== 0) score++;
        if (GetMoveDamageResult(predictedMove) >= C.MOVE_POWER_GOOD && GetBattleMoveSplit(predictedMove) === "SPLIT_PHYSICAL")
          score += 3;
      }
      break;
    case "EFFECT_MIRROR_COAT":
      if (!IsBattlerIncapacitated(battlerDef, D.defAbility) && predictedMove !== "MOVE_NONE") {
        if (G.disableStructs[battlerDef].tauntTimer !== 0) score++;
        if (GetMoveDamageResult(predictedMove) >= C.MOVE_POWER_GOOD && GetBattleMoveSplit(predictedMove) === "SPLIT_SPECIAL")
          score += 3;
      }
      break;
    case "EFFECT_FLAIL":
      if (GetWhoStrikesFirst(battlerAtk, battlerDef, true) === 0) {
        // Quirk: the "< 8" branch can never be reached (anything below 8 is already below 20).
        if (GetHealthPercentage(battlerAtk) < 20) score++;
        else if (GetHealthPercentage(battlerAtk) < 8) score += 2;
      }
      break;
    case "EFFECT_SHORE_UP":
      if (AI_WeatherHasEffect() && (G.battleWeather & C.WEATHER_SANDSTORM_ANY) && ShouldRecover(battlerAtk, battlerDef, move, 67))
        score += 3;
      else if (ShouldRecover(battlerAtk, battlerDef, move, 50))
        score += 2;
      break;
    case "EFFECT_FACADE":
      if (G.battleMons[battlerAtk].status1 & (C.STATUS1_POISON | C.STATUS1_BURN | C.STATUS1_PARALYSIS | C.STATUS1_TOXIC_POISON))
        score++;
      break;
    case "EFFECT_FOCUS_PUNCH":
      if (!isDoubleBattle && effectiveness > C.AI_EFFECTIVENESS_x0_5) {
        if (IsBattlerIncapacitated(battlerDef, D.defAbility)) score += 2;
        else if (G.battleMons[battlerDef].status2 & (C.STATUS2_INFATUATION | C.STATUS2_CONFUSION)) score++;
      }
      break;
    case "EFFECT_SMELLINGSALT":
      if (G.battleMons[battlerDef].status1 & C.STATUS1_PARALYSIS) score += 2;
      break;
    case "EFFECT_WAKE_UP_SLAP":
      if (G.battleMons[battlerDef].status1 & C.STATUS1_SLEEP) score += 2;
      break;
    case "EFFECT_REVENGE":
      if (!(G.battleMons[battlerDef].status1 & C.STATUS1_SLEEP)
        && !(G.battleMons[battlerDef].status2 & (C.STATUS2_INFATUATION | C.STATUS2_CONFUSION)))
        score += 2;
      break;
    case "EFFECT_ENDEAVOR":
      if (GetWhoStrikesFirst(battlerAtk, battlerDef, true) === 1) {
        if (GetHealthPercentage(battlerAtk) < 40) score++;
      } else if (GetHealthPercentage(battlerAtk) < 50) {
        score++;
      }
      break;
    case "EFFECT_RECHARGE":
      // Inclement: Rampage skips the recharge turn after a KO.
      if (D.atkAbility === "ABILITY_RAMPAGE" && CanIndexMoveFaintTarget(battlerAtk, battlerDef, G.ai.movesetIndex, 0))
        score += 4;
      break;
  }

  return score;
}
