// AI_CheckBadMove (battle_ai_main.c): the AI_FLAG_CHECK_BAD_MOVE pass. It lowers the score of moves that would
// fail, be blocked, or do nothing useful. Returns the new score (main.ts stores it as s8).

import {
  G, C, FOE, BATTLE_PARTNER, GetBattlerSide, IsBattlerAlive, idiv, toU8, PARTY_SIZE,
  STAT_ATK, STAT_DEF, STAT_SPEED, STAT_SPATK, STAT_SPDEF, STAT_ACC, STAT_EVASION,
  DEFAULT_STAT_STAGE, MIN_STAT_STAGE, MAX_STAT_STAGE,
} from "./state.ts";
import { gBattleMoves, moveHasFlag, ItemId_GetPocket } from "./data.ts";
import {
  AI_GetMoveAccuracy, AI_GetMoveEffectiveness, IsValidDoubleBattle, IsTargetingPartner, IsAffectedByPowder,
  DoesBattlerIgnoreAbilityChecks, IsSemiInvulnerable, IsAromaVeilProtectedMove, IsNonVolatileStatusMoveEffect,
  IsStatLoweringMoveEffect, AI_WeatherHasEffect, IsMoveRedirectionPrevented, IsConfusionMoveEffect,
  AI_CanPutToSleep, CountUsablePartyMons, BattlerStatCanRise, HasMoveWithSplit, HasMoveWithType,
  AI_IsBattlerGrounded, AreBattlersStatsMaxed, ShouldLowerStat, PartnerHasSameMoveEffectWithoutTarget,
  IsBattlerIncapacitated, AI_CanPoison, ShouldTryOHKO, AI_CanConfuse, AI_CanParalyze, GetHealthPercentage,
  TestMoveFlagsInMoveset, DoesPartnerHaveSameMoveEffect, IsWakeupTurn, IsBattlerTrapped, PartnerMoveIsSameNoTarget,
  AI_GetAbility, PartnerMoveEffectIsWeather, AI_CanBeInfatuated, AnyStatIsRaised, CanIndexMoveFaintTarget, AtMaxHp,
  AI_CanBurn, AI_CanSleep, HasDamagingMove, GetBattlerSecondaryDamage, ShouldUseRecoilMove, CanTargetFaintAi,
  AnyPartyMemberStatused, IsHazardMoveEffect, BattlerWillFaintFromWeather, IsPartyFullyHealedExceptBattler,
  IsAbilityOfRating, CountPositiveStatStages, CountNegativeStatStages, PartnerMoveEffectIsTerrain, PartnerMoveIs,
  GetBattlerSideSpeedAverage, PartnerMoveIsSameAsAttacker, IsInstructBannedMove, MoveRequiresRecharging,
  MoveCallsOtherMove, IsAiFaster,
} from "./util.ts";
import {
  GetMovePriority, SetTypeBeforeUsingMove, GET_MOVE_TYPE, IsBattlerGrounded, GetWhoStrikesFirst, IS_BATTLER_OF_TYPE,
  IS_MOVE_STATUS, IsShieldsDownProtected, IsHealBlockPreventingMove, IsAbilityOnField, GetBattleMoveSplit,
  DoesSubstituteBlockMove, GetUsedHeldItem, GetNaturePowerMove, CanBattlerGetOrLoseItem, IsRolePlayBannedAbilityAtk,
  IsRolePlayBannedAbility, IsSkillSwapBannedAbility, IsWorrySeedBannedAbility, IsGastroAcidBannedAbility,
  IsEntrainmentBannedAbilityAttacker, IsEntrainmentTargetOrSimpleBeamBannedAbility, CanFling,
  IsTelekinesisBannedSpecies, CanCamouflage, CanUseLastResort,
} from "./bridge.ts";

const NUM_BATTLE_STATS = 8;
/** gLastMoves / gLockedMoves value 0xFFFF. */
// TODO(port): the state has no agreed string for 0xFFFF (MOVE_UNAVAILABLE); this is the assumed spelling.
const MOVE_UNAVAILABLE = "MOVE_UNAVAILABLE";

const K = C as unknown as Record<string, number>;
/** gBattleMoves[move].target as the game's bit value. */
const targetBits = (move: string) => K[gBattleMoves(move).target] ?? 0;

/** GetGenderFromSpeciesAndPersonality for a battler, as the game's MON_MALE / MON_FEMALE / MON_GENDERLESS. */
// The state stores the resolved gender, so it is read from there instead of recomputed from the personality.
function battlerGender(b: number): number {
  const g = G.battleMons[b].gender;
  return g === "M" ? C.MON_MALE : g === "F" ? C.MON_FEMALE : C.MON_GENDERLESS;
}

/** The stat-boost and Haze checks shared by Haze and Psych Up. */
function hazeStatChecks(battlerAtk: number, battlerDef: number, score: number): number {
  const d = G.ai.data;
  for (let i = STAT_ATK; i < NUM_BATTLE_STATS; i++) {
    if (G.battleMons[battlerAtk].statStages[i] > DEFAULT_STAT_STAGE
      || G.battleMons[d.battlerAtkPartner].statStages[i] > DEFAULT_STAT_STAGE)
      score -= 10;
  }
  for (let i = STAT_ATK; i < NUM_BATTLE_STATS; i++) {
    if (G.battleMons[battlerDef].statStages[i] < DEFAULT_STAT_STAGE
      || G.battleMons[d.battlerDefPartner].statStages[i] < DEFAULT_STAT_STAGE)
      score -= 10;
  }
  return score;
}

export function AI_CheckBadMove(battlerAtk: number, battlerDef: number, move: string, score: number): number {
  const d = G.ai.data;
  // Quirk: the priority is kept in a u8, so negative priority (e.g. -3) reads as a big positive number and
  // counts as "priority > 0" below (Dazzling, Queenly Majesty, Psychic Terrain).
  const atkPriority = toU8(GetMovePriority(battlerAtk, move));
  const moveEffect = gBattleMoves(move).effect;
  let moveType: string;
  const moveTarget = targetBits(move);
  let accuracy = AI_GetMoveAccuracy(battlerAtk, battlerDef, d.atkAbility, d.defAbility, d.atkHoldEffect,
    d.defHoldEffect, move);
  const effectiveness = AI_GetMoveEffectiveness(move, battlerAtk, battlerDef);
  const isDoubleBattle = IsValidDoubleBattle(battlerAtk);
  const predictedMove = G.lastMoves[battlerDef];

  // The game sets the move type twice; harmless, kept for parity.
  SetTypeBeforeUsingMove(move, battlerAtk);
  moveType = GET_MOVE_TYPE(move);
  SetTypeBeforeUsingMove(move, battlerAtk);
  moveType = GET_MOVE_TYPE(move);

  if (IsTargetingPartner(battlerAtk, battlerDef))
    return score;

  moveType = GET_MOVE_TYPE(move);

  // Checks for moves that hit someone other than the user.
  if (!(targetBits(move) & C.MOVE_TARGET_USER)) {
    if (moveHasFlag(move, "FLAG_POWDER") && !IsAffectedByPowder(battlerDef, d.defAbility, d.defHoldEffect))
      return score - 20;

    // Quirk: Levitate only counts when the attacker *ignores* abilities (Mold Breaker); the check is inverted.
    // An ungrounded Levitate target is still caught by the type-effectiveness check below.
    if (moveType === "Ground"
      && !IsBattlerGrounded(battlerDef)
      && ((d.defAbility === "ABILITY_LEVITATE" && DoesBattlerIgnoreAbilityChecks(d.atkAbility, move))
        || d.defHoldEffect === "HOLD_EFFECT_AIR_BALLOON"
        || (G.statuses3[battlerDef] & (C.STATUS3_MAGNET_RISE | C.STATUS3_TELEKINESIS)))
      && !moveHasFlag(move, "FLAG_DMG_UNGROUNDED_IGNORE_TYPE_IF_FLYING"))
      return score - 20;

    // Target is in the air / underground and we would move first.
    if (IsSemiInvulnerable(battlerDef, move) && moveEffect !== "EFFECT_SEMI_INVULNERABLE"
      && GetWhoStrikesFirst(battlerAtk, battlerDef, true) !== 1)
      return score - 20;

    switch (effectiveness) {
      case C.AI_EFFECTIVENESS_x0:
        return score - 20;
      case C.AI_EFFECTIVENESS_x0_25:
        return score - 10;
    }

    // Target's ability.
    if (!DoesBattlerIgnoreAbilityChecks(d.atkAbility, move)) {
      switch (d.defAbility) {
        case "ABILITY_MAGIC_GUARD":
          switch (moveEffect) {
            case "EFFECT_POISON":
            case "EFFECT_WILL_O_WISP":
            case "EFFECT_TOXIC":
            case "EFFECT_LEECH_SEED":
              score -= 5;
              break;
            case "EFFECT_CURSE":
              if (IS_BATTLER_OF_TYPE(battlerAtk, "Ghost"))
                score -= 5;
              break;
          }
          break;
        case "ABILITY_VOLT_ABSORB":
        case "ABILITY_MOTOR_DRIVE":
        case "ABILITY_LIGHTNING_ROD":
          if (moveType === "Electric")
            return score - 20;
          break;
        case "ABILITY_WATER_ABSORB":
        case "ABILITY_DRY_SKIN":
        case "ABILITY_STORM_DRAIN":
          if (moveType === "Water")
            return score - 20;
          break;
        case "ABILITY_FLASH_FIRE":
          if (moveType === "Fire")
            return score - 20;
          break;
        case "ABILITY_WONDER_GUARD":
          if (effectiveness !== C.AI_EFFECTIVENESS_x2 && effectiveness !== C.AI_EFFECTIVENESS_x4)
            return 0;
          break;
        case "ABILITY_SAP_SIPPER":
          if (moveType === "Grass")
            return score - 20;
          break;
        case "ABILITY_JUSTIFIED":
          if (moveType === "Dark" && !IS_MOVE_STATUS(move))
            return score - 10;
          break;
        case "ABILITY_RATTLED":
          if (!IS_MOVE_STATUS(move) && (moveType === "Dark" || moveType === "Ghost" || moveType === "Bug"))
            return score - 10;
          break;
        case "ABILITY_SOUNDPROOF":
          if (moveHasFlag(move, "FLAG_SOUND"))
            return score - 20;
          break;
        case "ABILITY_BULLETPROOF":
          if (moveHasFlag(move, "FLAG_BALLISTIC"))
            return score - 20;
          break;
        case "ABILITY_DAZZLING":
        case "ABILITY_QUEENLY_MAJESTY":
          if (atkPriority > 0)
            return score - 20;
          break;
        case "ABILITY_AROMA_VEIL":
          if (IsAromaVeilProtectedMove(move))
            return score - 20;
          break;
        case "ABILITY_SWEET_VEIL":
          if (moveEffect === "EFFECT_SLEEP" || moveEffect === "EFFECT_YAWN")
            return score - 10;
          break;
        case "ABILITY_FLOWER_VEIL":
          if (IS_BATTLER_OF_TYPE(battlerDef, "Grass")
            && (IsNonVolatileStatusMoveEffect(moveEffect) || IsStatLoweringMoveEffect(moveEffect)))
            return score - 10;
          break;
        case "ABILITY_MAGIC_BOUNCE":
          if (moveHasFlag(move, "FLAG_MAGIC_COAT_AFFECTED"))
            return score - 20;
          break;
        case "ABILITY_CONTRARY":
          if (IsStatLoweringMoveEffect(moveEffect))
            return score - 20;
          break;
        case "ABILITY_CLEAR_BODY":
        case "ABILITY_FULL_METAL_BODY":
        case "ABILITY_WHITE_SMOKE":
          if (IsStatLoweringMoveEffect(moveEffect))
            return score - 10;
          break;
        case "ABILITY_HYPER_CUTTER":
          if ((moveEffect === "EFFECT_ATTACK_DOWN" || moveEffect === "EFFECT_ATTACK_DOWN_2")
            && move !== "MOVE_PLAY_NICE" && move !== "MOVE_NOBLE_ROAR" && move !== "MOVE_TEARFUL_LOOK"
            && move !== "MOVE_VENOM_DRENCH")
            return score - 10;
          break;
        case "ABILITY_KEEN_EYE":
          if (moveEffect === "EFFECT_ACCURACY_DOWN" || moveEffect === "EFFECT_ACCURACY_DOWN_2")
            return score - 10;
          break;
        case "ABILITY_BIG_PECKS":
          if (moveEffect === "EFFECT_DEFENSE_DOWN" || moveEffect === "EFFECT_DEFENSE_DOWN_2")
            return score - 10;
          break;
        case "ABILITY_DEFIANT":
        case "ABILITY_COMPETITIVE":
          if (IsStatLoweringMoveEffect(moveEffect) && !IsTargetingPartner(battlerAtk, battlerDef))
            return score - 8;
          break;
        case "ABILITY_COMATOSE":
          if (IsNonVolatileStatusMoveEffect(moveEffect))
            return score - 10;
          break;
        case "ABILITY_SHIELDS_DOWN":
          // Quirk: checks the attacker's Shields Down form, not the target's.
          if (IsShieldsDownProtected(battlerAtk) && IsNonVolatileStatusMoveEffect(moveEffect))
            return score - 10;
          break;
        case "ABILITY_WONDER_SKIN":
          if (IS_MOVE_STATUS(move))
            accuracy = 50;
          break;
        case "ABILITY_LEAF_GUARD":
          if (AI_WeatherHasEffect() && (G.battleWeather & C.WEATHER_SUN_ANY)
            && d.defHoldEffect !== "HOLD_EFFECT_UTILITY_UMBRELLA"
            && IsNonVolatileStatusMoveEffect(moveEffect))
            return score - 10;
          break;
      }

      // Target's partner's ability.
      if (isDoubleBattle) {
        switch (d.defPartnerAbility) {
          case "ABILITY_LIGHTNING_ROD":
            if (moveType === "Electric" && !IsMoveRedirectionPrevented(move, d.atkAbility))
              return score - 20;
            break;
          case "ABILITY_STORM_DRAIN":
            if (moveType === "Water" && !IsMoveRedirectionPrevented(move, d.atkAbility))
              return score - 20;
            break;
          case "ABILITY_MAGIC_BOUNCE":
            if (moveHasFlag(move, "FLAG_MAGIC_COAT_AFFECTED")
              && (moveTarget & (C.MOVE_TARGET_BOTH | C.MOVE_TARGET_FOES_AND_ALLY | C.MOVE_TARGET_OPPONENTS_FIELD)))
              return score - 20;
            break;
          case "ABILITY_SWEET_VEIL":
            if (moveEffect === "EFFECT_SLEEP" || moveEffect === "EFFECT_YAWN")
              return score - 20;
            break;
          case "ABILITY_FLOWER_VEIL":
            if (IS_BATTLER_OF_TYPE(battlerDef, "Grass")
              && (IsNonVolatileStatusMoveEffect(moveEffect) || IsStatLoweringMoveEffect(moveEffect)))
              return score - 10;
            break;
          case "ABILITY_AROMA_VEIL":
            if (IsAromaVeilProtectedMove(move))
              return score - 10;
            break;
          case "ABILITY_DAZZLING":
          case "ABILITY_QUEENLY_MAJESTY":
            if (atkPriority > 0)
              return score - 10;
            break;
        }
      }
    }

    // Quirk: the Prankster-vs-Dark check is wrapped in `#if B_PRANKSTER >= GEN_7`, but B_PRANKSTER is never
    // defined (the config is B_PRANKSTER_DARK_TYPES), so the check is compiled out of the game. Not ported.

    // Terrain.
    if (G.fieldStatuses & C.STATUS_FIELD_ELECTRIC_TERRAIN) {
      if (moveEffect === "EFFECT_SLEEP" || moveEffect === "EFFECT_YAWN")
        return score - 20;
    }
    if (G.fieldStatuses & C.STATUS_FIELD_MISTY_TERRAIN) {
      if (IsNonVolatileStatusMoveEffect(moveEffect) || IsConfusionMoveEffect(moveEffect))
        return score - 20;
    }
    if (G.fieldStatuses & C.STATUS_FIELD_PSYCHIC_TERRAIN) {
      // Quirk: no grounded check on the target, and negative priority counts too (u8 priority).
      if (atkPriority > 0 && gBattleMoves(move).target !== "MOVE_TARGET_USER")
        return score - 20;
    }
  }

  // Checks for every move, including self-targeting ones.

  if (G.disableStructs[battlerAtk].throatChopTimer && moveHasFlag(move, "FLAG_SOUND"))
    return 0; // can't be selected
  if ((G.statuses3[battlerAtk] & C.STATUS3_HEAL_BLOCK) && IsHealBlockPreventingMove(battlerAtk, move))
    return 0; // can't be selected

  // WEATHER_HAS_EFFECT
  if (!IsAbilityOnField("ABILITY_CLOUD_NINE") && !IsAbilityOnField("ABILITY_AIR_LOCK")) {
    if (G.battleWeather & C.WEATHER_PRIMAL_ANY) {
      switch (move) {
        case "MOVE_SUNNY_DAY":
        case "MOVE_RAIN_DANCE":
        case "MOVE_HAIL":
        case "MOVE_SANDSTORM":
          return score - 30;
      }
    }
    if (!IS_MOVE_STATUS(move)) {
      if (G.battleWeather & C.WEATHER_SUN_PRIMAL) {
        if (moveType === "Water")
          return score - 30;
      } else if (G.battleWeather & C.WEATHER_RAIN_PRIMAL) {
        if (moveType === "Fire")
          return score - 30;
      }
    }
  }

  switch (moveEffect) {
    default:
      break;
    case "EFFECT_SLEEP":
      if (!AI_CanPutToSleep(battlerAtk, battlerDef, d.defAbility, move, d.partnerMove))
        score -= 10;
      break;
    case "EFFECT_EXPLOSION":
      if (!(G.ai.aiFlags & C.AI_FLAG_WILL_SUICIDE))
        score -= 2;
      if (effectiveness === C.AI_EFFECTIVENESS_x0) {
        score -= 10;
      } else if (IsAbilityOnField("ABILITY_DAMP") && !DoesBattlerIgnoreAbilityChecks(d.atkAbility, move)) {
        score -= 10;
      } else if (CountUsablePartyMons(battlerAtk) === 0) {
        if (CountUsablePartyMons(battlerDef) !== 0)
          score -= 10;
        else
          score--;
      }
      break;
    case "EFFECT_DREAM_EATER":
      if (!(G.battleMons[battlerDef].status1 & C.STATUS1_SLEEP) || d.defAbility === "ABILITY_COMATOSE")
        score -= 8;
      else if (effectiveness === C.AI_EFFECTIVENESS_x0)
        score -= 10;
      break;

    // Stat raising
    case "EFFECT_ATTACK_UP":
    case "EFFECT_ATTACK_UP_2":
      if (!BattlerStatCanRise(battlerAtk, d.atkAbility, STAT_ATK) || !HasMoveWithSplit(battlerAtk, "SPLIT_PHYSICAL"))
        score -= 10;
      break;
    case "EFFECT_STUFF_CHEEKS":
    case "EFFECT_DEFENSE_UP":
    case "EFFECT_DEFENSE_UP_2":
    case "EFFECT_DEFENSE_UP_3":
    case "EFFECT_DEFENSE_CURL":
      // Stuff Cheeks can't be selected without a berry; otherwise it continues like Defense Up.
      if (moveEffect === "EFFECT_STUFF_CHEEKS" && ItemId_GetPocket(G.battleMons[battlerAtk].item) !== "POCKET_BERRIES")
        return 0;
      if (!BattlerStatCanRise(battlerAtk, d.atkAbility, STAT_DEF))
        score -= 10;
      break;
    case "EFFECT_SPECIAL_ATTACK_UP":
    case "EFFECT_SPECIAL_ATTACK_UP_2":
    case "EFFECT_SPECIAL_ATTACK_UP_3":
      if (!BattlerStatCanRise(battlerAtk, d.atkAbility, STAT_SPATK) || !HasMoveWithSplit(battlerAtk, "SPLIT_SPECIAL"))
        score -= 10;
      break;
    case "EFFECT_SPECIAL_DEFENSE_UP":
    case "EFFECT_SPECIAL_DEFENSE_UP_2":
      if (!BattlerStatCanRise(battlerAtk, d.atkAbility, STAT_SPDEF))
        score -= 10;
      break;
    case "EFFECT_ACCURACY_UP":
    case "EFFECT_ACCURACY_UP_2":
      if (!BattlerStatCanRise(battlerAtk, d.atkAbility, STAT_ACC))
        score -= 10;
      break;
    case "EFFECT_EVASION_UP":
    case "EFFECT_EVASION_UP_2":
    case "EFFECT_MINIMIZE":
      if (!BattlerStatCanRise(battlerAtk, d.atkAbility, STAT_EVASION))
        score -= 10;
      break;
    case "EFFECT_COSMIC_POWER":
      if (!BattlerStatCanRise(battlerAtk, d.atkAbility, STAT_DEF))
        score -= 10;
      else if (!BattlerStatCanRise(battlerAtk, d.atkAbility, STAT_SPDEF))
        score -= 8;
      break;
    case "EFFECT_BULK_UP":
      if (!BattlerStatCanRise(battlerAtk, d.atkAbility, STAT_ATK) || !HasMoveWithSplit(battlerAtk, "SPLIT_PHYSICAL"))
        score -= 10;
      else if (!BattlerStatCanRise(battlerAtk, d.atkAbility, STAT_DEF))
        score -= 8;
      break;
    case "EFFECT_CALM_MIND":
      if (!BattlerStatCanRise(battlerAtk, d.atkAbility, STAT_SPATK))
        score -= 10;
      else if (!BattlerStatCanRise(battlerAtk, d.atkAbility, STAT_SPDEF))
        score -= 8;
      break;
    case "EFFECT_DRAGON_DANCE":
      if (!BattlerStatCanRise(battlerAtk, d.atkAbility, STAT_ATK) || !HasMoveWithSplit(battlerAtk, "SPLIT_PHYSICAL"))
        score -= 10;
      else if (!BattlerStatCanRise(battlerAtk, d.atkAbility, STAT_SPEED))
        score -= 8;
      break;
    case "EFFECT_COIL":
      if (!BattlerStatCanRise(battlerAtk, d.atkAbility, STAT_ACC))
        score -= 10;
      else if (!BattlerStatCanRise(battlerAtk, d.atkAbility, STAT_ATK) || !HasMoveWithSplit(battlerAtk, "SPLIT_PHYSICAL"))
        score -= 8;
      else if (!BattlerStatCanRise(battlerAtk, d.atkAbility, STAT_DEF))
        score -= 6;
      break;
    case "EFFECT_ATTACK_ACCURACY_UP": // Hone Claws
      if (d.atkAbility !== "ABILITY_CONTRARY") {
        if (G.battleMons[battlerAtk].statStages[STAT_ATK] >= MAX_STAT_STAGE
          && (G.battleMons[battlerAtk].statStages[STAT_ACC] >= MAX_STAT_STAGE
            || !HasMoveWithSplit(battlerAtk, "SPLIT_PHYSICAL")))
          score -= 10;
        break;
      } else {
        score -= 10;
      }
      break;
    case "EFFECT_CHARGE":
      if (G.statuses3[battlerAtk] & C.STATUS3_CHARGED_UP)
        score -= 20;
      else if (!HasMoveWithType(battlerAtk, "Electric"))
        score -= 10;
      else if (!BattlerStatCanRise(battlerAtk, d.atkAbility, STAT_SPDEF))
        score -= 5;
      break;
    case "EFFECT_QUIVER_DANCE":
    case "EFFECT_GEOMANCY":
      if (G.battleMons[battlerAtk].statStages[STAT_SPATK] >= MAX_STAT_STAGE
        || !HasMoveWithSplit(battlerAtk, "SPLIT_SPECIAL"))
        score -= 10;
      else if (!BattlerStatCanRise(battlerAtk, d.atkAbility, STAT_SPEED))
        score -= 8;
      else if (!BattlerStatCanRise(battlerAtk, d.atkAbility, STAT_SPDEF))
        score -= 6;
      break;
    case "EFFECT_SHIFT_GEAR":
      if (!BattlerStatCanRise(battlerAtk, d.atkAbility, STAT_ATK) || !HasMoveWithSplit(battlerAtk, "SPLIT_PHYSICAL"))
        score -= 10;
      else if (!BattlerStatCanRise(battlerAtk, d.atkAbility, STAT_SPEED))
        score -= 8;
      break;
    case "EFFECT_SHELL_SMASH":
      if (d.atkAbility === "ABILITY_CONTRARY") {
        if (!BattlerStatCanRise(battlerAtk, d.atkAbility, STAT_DEF))
          score -= 10;
        else if (!BattlerStatCanRise(battlerAtk, d.atkAbility, STAT_SPDEF))
          score -= 8;
      } else {
        if (!BattlerStatCanRise(battlerAtk, d.atkAbility, STAT_ATK) || !HasMoveWithSplit(battlerAtk, "SPLIT_PHYSICAL"))
          score -= 10;
        else if (!BattlerStatCanRise(battlerAtk, d.atkAbility, STAT_SPATK)
          || !HasMoveWithSplit(battlerAtk, "SPLIT_SPECIAL"))
          score -= 8;
        else if (!BattlerStatCanRise(battlerAtk, d.atkAbility, STAT_SPEED))
          score -= 6;
      }
      break;
    case "EFFECT_GROWTH":
    case "EFFECT_ATTACK_SPATK_UP": // Work Up
      if (!BattlerStatCanRise(battlerAtk, d.atkAbility, STAT_ATK) || !HasMoveWithSplit(battlerAtk, "SPLIT_PHYSICAL"))
        score -= 10;
      else if (!BattlerStatCanRise(battlerAtk, d.atkAbility, STAT_SPATK)
        || !HasMoveWithSplit(battlerAtk, "SPLIT_SPECIAL"))
        score -= 8;
      break;
    case "EFFECT_ROTOTILLER":
      if (isDoubleBattle) {
        if (!(IS_BATTLER_OF_TYPE(battlerAtk, "Grass")
            && AI_IsBattlerGrounded(battlerAtk)
            && (BattlerStatCanRise(battlerAtk, d.atkAbility, STAT_ATK)
              || BattlerStatCanRise(battlerAtk, d.atkAbility, STAT_SPATK)))
          && !(IS_BATTLER_OF_TYPE(d.battlerAtkPartner, "Grass")
            && AI_IsBattlerGrounded(d.battlerAtkPartner)
            && d.atkPartnerAbility !== "ABILITY_CONTRARY"
            && (BattlerStatCanRise(d.battlerAtkPartner, d.atkPartnerAbility, STAT_ATK)
              || BattlerStatCanRise(d.battlerAtkPartner, d.atkPartnerAbility, STAT_SPATK)))) {
          score -= 10;
        }
      } else if (!(IS_BATTLER_OF_TYPE(battlerAtk, "Grass")
        && AI_IsBattlerGrounded(battlerAtk)
        && (BattlerStatCanRise(battlerAtk, d.atkAbility, STAT_ATK)
          || BattlerStatCanRise(battlerAtk, d.atkAbility, STAT_SPATK)))) {
        score -= 10;
      }
      break;
    case "EFFECT_GEAR_UP":
      if (d.atkAbility === "ABILITY_PLUS" || d.atkAbility === "ABILITY_MINUS") {
        if (!BattlerStatCanRise(battlerAtk, d.atkAbility, STAT_ATK) || !HasMoveWithSplit(battlerAtk, "SPLIT_PHYSICAL"))
          score -= 10;
        else if (!BattlerStatCanRise(battlerAtk, d.atkAbility, STAT_SPATK)
          || !HasMoveWithSplit(battlerAtk, "SPLIT_SPECIAL"))
          score -= 8;
        break;
      } else if (!isDoubleBattle) {
        score -= 10;
      }
      if (isDoubleBattle) {
        if (d.atkPartnerAbility === "ABILITY_PLUS" || d.atkPartnerAbility === "ABILITY_MINUS") {
          // Quirk: looks at the attacker's moves, not the partner's, when judging the partner's boost.
          if ((!BattlerStatCanRise(d.battlerAtkPartner, d.atkPartnerAbility, STAT_ATK)
              || !HasMoveWithSplit(battlerAtk, "SPLIT_PHYSICAL"))
            && (!BattlerStatCanRise(d.battlerAtkPartner, d.atkPartnerAbility, STAT_SPATK)
              || !HasMoveWithSplit(battlerAtk, "SPLIT_SPECIAL")))
            score -= 10;
        } else if (d.atkAbility !== "ABILITY_PLUS" && d.atkAbility !== "ABILITY_MINUS") {
          score -= 10;
        }
      }
      break;
    case "EFFECT_ACUPRESSURE":
      if (DoesSubstituteBlockMove(battlerAtk, battlerDef, move) || AreBattlersStatsMaxed(battlerDef))
        score -= 10;
      break;
    case "EFFECT_MAGNETIC_FLUX":
      if (d.atkAbility === "ABILITY_PLUS" || d.atkAbility === "ABILITY_MINUS") {
        if (!BattlerStatCanRise(battlerAtk, d.atkAbility, STAT_DEF))
          score -= 10;
        else if (!BattlerStatCanRise(battlerAtk, d.atkAbility, STAT_SPDEF))
          score -= 8;
      } else if (!isDoubleBattle) {
        score -= 10;
      }
      if (isDoubleBattle) {
        if (d.atkPartnerAbility === "ABILITY_PLUS" || d.atkPartnerAbility === "ABILITY_MINUS") {
          if (!BattlerStatCanRise(d.battlerAtkPartner, d.atkPartnerAbility, STAT_DEF))
            score -= 10;
          else if (!BattlerStatCanRise(d.battlerAtkPartner, d.atkPartnerAbility, STAT_SPDEF))
            score -= 8;
        } else if (d.atkAbility !== "ABILITY_PLUS" && d.atkAbility !== "ABILITY_MINUS") {
          score -= 10;
        }
      }
      break;

    // Stat lowering
    case "EFFECT_ATTACK_DOWN":
    case "EFFECT_ATTACK_DOWN_2":
      if (!ShouldLowerStat(battlerDef, d.defAbility, STAT_ATK))
        score -= 10;
      else if (d.defAbility === "ABILITY_HYPER_CUTTER")
        score -= 10;
      break;
    case "EFFECT_DEFENSE_DOWN":
    case "EFFECT_DEFENSE_DOWN_2":
      if (!ShouldLowerStat(battlerDef, d.defAbility, STAT_DEF))
        score -= 10;
      break;
    case "EFFECT_SPEED_DOWN":
    case "EFFECT_SPEED_DOWN_2":
      if (!ShouldLowerStat(battlerDef, d.defAbility, STAT_SPEED))
        score -= 10;
      else if (d.defAbility === "ABILITY_SPEED_BOOST")
        score -= 10;
      break;
    case "EFFECT_SPECIAL_ATTACK_DOWN":
    case "EFFECT_SPECIAL_ATTACK_DOWN_2":
      if (!ShouldLowerStat(battlerDef, d.defAbility, STAT_SPATK))
        score -= 10;
      break;
    case "EFFECT_SPECIAL_DEFENSE_DOWN":
    case "EFFECT_SPECIAL_DEFENSE_DOWN_2":
      if (!ShouldLowerStat(battlerDef, d.defAbility, STAT_SPDEF))
        score -= 10;
      break;
    case "EFFECT_ACCURACY_DOWN":
    case "EFFECT_ACCURACY_DOWN_2":
      if (!ShouldLowerStat(battlerDef, d.defAbility, STAT_ACC))
        score -= 10;
      else if (d.defAbility === "ABILITY_KEEN_EYE")
        score -= 8;
      break;
    case "EFFECT_EVASION_DOWN":
    case "EFFECT_EVASION_DOWN_2":
      if (!ShouldLowerStat(battlerDef, d.defAbility, STAT_EVASION))
        score -= 10;
      break;
    case "EFFECT_TICKLE":
      if (!ShouldLowerStat(battlerDef, d.defAbility, STAT_ATK))
        score -= 10;
      else if (!ShouldLowerStat(battlerDef, d.defAbility, STAT_DEF))
        score -= 8;
      break;
    case "EFFECT_VENOM_DRENCH":
      if (!(G.battleMons[battlerDef].status1 & C.STATUS1_PSN_ANY)) {
        score -= 10;
      } else {
        if (!ShouldLowerStat(battlerDef, d.defAbility, STAT_SPEED))
          score -= 10;
        else if (!ShouldLowerStat(battlerDef, d.defAbility, STAT_SPATK))
          score -= 8;
        else if (!ShouldLowerStat(battlerDef, d.defAbility, STAT_ATK))
          score -= 6;
      }
      break;
    case "EFFECT_NOBLE_ROAR":
      if (!ShouldLowerStat(battlerDef, d.defAbility, STAT_SPATK))
        score -= 10;
      else if (!ShouldLowerStat(battlerDef, d.defAbility, STAT_ATK))
        score -= 8;
      break;
    case "EFFECT_CAPTIVATE": {
      const atkGender = battlerGender(battlerAtk);
      const defGender = battlerGender(battlerDef);
      if (atkGender === C.MON_GENDERLESS || defGender === C.MON_GENDERLESS || atkGender === defGender)
        score -= 10;
      break;
    }

    // Other
    case "EFFECT_HAZE":
      if (PartnerHasSameMoveEffectWithoutTarget(d.battlerAtkPartner, move, d.partnerMove))
        score -= 10;
      else
        score = hazeStatChecks(battlerAtk, battlerDef, score);
      break;
    case "EFFECT_LEVEL_DAMAGE":
    case "EFFECT_PSYWAVE":
    case "EFFECT_RETURN":
    case "EFFECT_PRESENT":
    case "EFFECT_FRUSTRATION":
    case "EFFECT_SONICBOOM":
    case "EFFECT_SKULL_BASH":
    case "EFFECT_FOCUS_PUNCH":
    case "EFFECT_SUPERPOWER":
    case "EFFECT_LOW_KICK":
      if (d.defAbility === "ABILITY_WONDER_GUARD" && effectiveness < C.AI_EFFECTIVENESS_x2)
        score -= 10;
      break;
    case "EFFECT_COUNTER":
    case "EFFECT_MIRROR_COAT":
      if (IsBattlerIncapacitated(battlerDef, d.defAbility)
        || (G.battleMons[battlerDef].status2 & (C.STATUS2_INFATUATION | C.STATUS2_CONFUSION)))
        score--;
      // Quirk: the substitute check is against the target's partner, not the target.
      if (predictedMove === "MOVE_NONE" || GetBattleMoveSplit(predictedMove) === "SPLIT_STATUS"
        || DoesSubstituteBlockMove(battlerAtk, d.battlerDefPartner, predictedMove))
        score -= 10;
      break;
    case "EFFECT_ROAR":
      if (CountUsablePartyMons(battlerDef) === 0)
        score -= 10;
      else if (d.defAbility === "ABILITY_SUCTION_CUPS")
        score -= 10;
      break;
    case "EFFECT_TOXIC_THREAD":
    case "EFFECT_POISON":
    case "EFFECT_TOXIC":
      // Toxic Thread first loses a point if Speed can't drop, then continues like Poison.
      if (moveEffect === "EFFECT_TOXIC_THREAD" && !ShouldLowerStat(battlerDef, d.defAbility, STAT_SPEED))
        score--;
      if (!AI_CanPoison(battlerAtk, battlerDef, d.defAbility, move, d.partnerMove))
        score -= 10;
      break;
    case "EFFECT_LIGHT_SCREEN":
      if ((G.sideStatuses[GetBattlerSide(battlerAtk)] & C.SIDE_STATUS_LIGHTSCREEN)
        || PartnerHasSameMoveEffectWithoutTarget(d.battlerAtkPartner, move, d.partnerMove))
        score -= 10;
      break;
    case "EFFECT_REFLECT":
      if ((G.sideStatuses[GetBattlerSide(battlerAtk)] & C.SIDE_STATUS_REFLECT)
        || PartnerHasSameMoveEffectWithoutTarget(d.battlerAtkPartner, move, d.partnerMove))
        score -= 10;
      break;
    case "EFFECT_AURORA_VEIL":
      if ((G.sideStatuses[GetBattlerSide(battlerAtk)] & C.SIDE_STATUS_AURORA_VEIL)
        || PartnerHasSameMoveEffectWithoutTarget(d.battlerAtkPartner, move, d.partnerMove)
        || !(G.battleWeather & C.WEATHER_HAIL_ANY))
        score -= 10;
      break;
    case "EFFECT_OHKO":
      if (!ShouldTryOHKO(battlerAtk, battlerDef, d.atkAbility, d.defAbility, accuracy, move))
        score -= 10;
      break;
    case "EFFECT_MIST":
      if ((G.sideStatuses[GetBattlerSide(battlerAtk)] & C.SIDE_STATUS_MIST)
        || PartnerHasSameMoveEffectWithoutTarget(d.battlerAtkPartner, move, d.partnerMove))
        score -= 10;
      break;
    case "EFFECT_FOCUS_ENERGY":
      if (G.battleMons[battlerAtk].status2 & C.STATUS2_FOCUS_ENERGY)
        score -= 10;
      break;
    case "EFFECT_CONFUSE":
    case "EFFECT_SWAGGER":
    case "EFFECT_FLATTER":
      if (!AI_CanConfuse(battlerAtk, battlerDef, d.defAbility, d.battlerAtkPartner, move, d.partnerMove))
        score -= 20;
      break;
    case "EFFECT_PARALYZE":
      if (!AI_CanParalyze(battlerAtk, battlerDef, d.defAbility, move, d.partnerMove))
        score -= 20;
      break;
    case "EFFECT_SUBSTITUTE":
      if ((G.battleMons[battlerAtk].status2 & C.STATUS2_SUBSTITUTE) || d.defAbility === "ABILITY_INFILTRATOR")
        score -= 8;
      else if (GetHealthPercentage(battlerAtk) <= 25)
        score -= 10;
      else if (C.B_SOUND_SUBSTITUTE >= C.GEN_6 && TestMoveFlagsInMoveset(battlerDef, "FLAG_SOUND"))
        score -= 8;
      break;
    case "EFFECT_LEECH_SEED":
      if ((G.statuses3[battlerDef] & C.STATUS3_LEECHSEED)
        || IS_BATTLER_OF_TYPE(battlerDef, "Grass")
        || DoesPartnerHaveSameMoveEffect(d.battlerAtkPartner, battlerDef, move, d.partnerMove))
        score -= 20;
      else if (d.defAbility === "ABILITY_LIQUID_OOZE")
        score -= 3;
      break;
    case "EFFECT_DISABLE":
      if (G.disableStructs[battlerDef].disableTimer === 0
        && (C.B_MENTAL_HERB >= C.GEN_5 && d.defHoldEffect !== "HOLD_EFFECT_MENTAL_HERB")
        && !PartnerHasSameMoveEffectWithoutTarget(d.battlerAtkPartner, move, d.partnerMove)) {
        if (GetWhoStrikesFirst(battlerAtk, battlerDef, true) === 0) {
          if (G.lastMoves[battlerDef] === "MOVE_NONE" || G.lastMoves[battlerDef] === MOVE_UNAVAILABLE)
            score -= 10;
        } else if (predictedMove === "MOVE_NONE") {
          score -= 10;
        }
      } else {
        score -= 10;
      }
      break;
    case "EFFECT_ENCORE":
      if (G.disableStructs[battlerDef].encoreTimer === 0
        && (C.B_MENTAL_HERB >= C.GEN_5 && d.defHoldEffect !== "HOLD_EFFECT_MENTAL_HERB")
        && !DoesPartnerHaveSameMoveEffect(d.battlerAtkPartner, battlerDef, move, d.partnerMove)) {
        if (GetWhoStrikesFirst(battlerAtk, battlerDef, true) === 0) {
          if (G.lastMoves[battlerDef] === "MOVE_NONE" || G.lastMoves[battlerDef] === MOVE_UNAVAILABLE)
            score -= 10;
        } else if (predictedMove === "MOVE_NONE") {
          score -= 10;
        }
      } else {
        score -= 10;
      }
      break;
    case "EFFECT_SNORE":
    case "EFFECT_SLEEP_TALK":
      // Quirk: penalised unless the user is asleep AND has Comatose, so a normally sleeping mon is penalised too.
      if (IsWakeupTurn(battlerAtk)
        || (!(G.battleMons[battlerAtk].status1 & C.STATUS1_SLEEP) || d.atkAbility !== "ABILITY_COMATOSE"))
        score -= 10;
      break;
    case "EFFECT_MEAN_LOOK":
      if (IsBattlerTrapped(battlerDef, true)
        || DoesPartnerHaveSameMoveEffect(d.battlerAtkPartner, battlerDef, move, d.partnerMove))
        score -= 10;
      break;
    case "EFFECT_NIGHTMARE":
      if (G.battleMons[battlerDef].status2 & C.STATUS2_NIGHTMARE)
        score -= 10;
      else if (!(G.battleMons[battlerDef].status1 & C.STATUS1_SLEEP) || d.defAbility === "ABILITY_COMATOSE")
        score -= 8;
      else if (DoesPartnerHaveSameMoveEffect(d.battlerAtkPartner, battlerDef, move, d.partnerMove))
        score -= 10;
      break;
    case "EFFECT_CURSE":
      if (IS_BATTLER_OF_TYPE(battlerAtk, "Ghost")) {
        if ((G.battleMons[battlerDef].status2 & C.STATUS2_CURSED)
          || DoesPartnerHaveSameMoveEffect(d.battlerAtkPartner, battlerDef, move, d.partnerMove))
          score -= 10;
        else if (GetHealthPercentage(battlerAtk) <= 50)
          score -= 6;
      } else {
        if (!BattlerStatCanRise(battlerAtk, d.atkAbility, STAT_ATK) || !HasMoveWithSplit(battlerAtk, "SPLIT_PHYSICAL"))
          score -= 10;
        else if (!BattlerStatCanRise(battlerAtk, d.atkAbility, STAT_DEF))
          score -= 8;
      }
      break;
    case "EFFECT_SPIKES":
      if (G.sideTimers[GetBattlerSide(battlerDef)].spikesAmount >= 3)
        score -= 10;
      else if (PartnerMoveIsSameNoTarget(d.battlerAtkPartner, move, d.partnerMove)
        && G.sideTimers[GetBattlerSide(battlerDef)].spikesAmount === 2)
        score -= 10;
      break;
    case "EFFECT_STEALTH_ROCK":
      if (G.sideTimers[GetBattlerSide(battlerDef)].stealthRockAmount > 0
        || PartnerMoveIsSameNoTarget(d.battlerAtkPartner, move, d.partnerMove))
        score -= 10;
      break;
    case "EFFECT_TOXIC_SPIKES":
      if (G.sideTimers[GetBattlerSide(battlerDef)].toxicSpikesAmount >= 2)
        score -= 10;
      else if (PartnerMoveIsSameNoTarget(d.battlerAtkPartner, move, d.partnerMove)
        && G.sideTimers[GetBattlerSide(battlerDef)].toxicSpikesAmount === 1)
        score -= 10;
      break;
    case "EFFECT_STICKY_WEB":
      // Quirk: the second branch repeats the first condition, so it can never fire.
      if (G.sideTimers[GetBattlerSide(battlerDef)].stickyWebAmount)
        score -= 10;
      else if (PartnerMoveIsSameNoTarget(d.battlerAtkPartner, move, d.partnerMove)
        && G.sideTimers[GetBattlerSide(battlerDef)].stickyWebAmount)
        score -= 10;
      break;
    case "EFFECT_FORESIGHT":
      if (G.battleMons[battlerDef].status2 & C.STATUS2_FORESIGHT)
        score -= 10;
      else if (G.battleMons[battlerDef].statStages[STAT_EVASION] <= 4
        || !IS_BATTLER_OF_TYPE(battlerDef, "Ghost")
        || DoesPartnerHaveSameMoveEffect(d.battlerAtkPartner, battlerDef, move, d.partnerMove))
        score -= 9;
      break;
    case "EFFECT_PERISH_SONG":
      if (isDoubleBattle) {
        if (CountUsablePartyMons(battlerAtk) === 0
          && d.atkAbility !== "ABILITY_SOUNDPROOF"
          && d.atkPartnerAbility !== "ABILITY_SOUNDPROOF"
          && CountUsablePartyMons(FOE(battlerAtk)) >= 1) {
          score -= 10;
        } else if ((!IsBattlerAlive(FOE(battlerAtk)) || AI_GetAbility(FOE(battlerAtk)) === "ABILITY_SOUNDPROOF"
            || (G.statuses3[FOE(battlerAtk)] & C.STATUS3_PERISH_SONG))
          && (!IsBattlerAlive(BATTLE_PARTNER(FOE(battlerAtk)))
            || AI_GetAbility(BATTLE_PARTNER(FOE(battlerAtk))) === "ABILITY_SOUNDPROOF"
            || (G.statuses3[BATTLE_PARTNER(FOE(battlerAtk))] & C.STATUS3_PERISH_SONG))) {
          score -= 10;
        } else if (DoesPartnerHaveSameMoveEffect(d.battlerAtkPartner, battlerDef, move, d.partnerMove)) {
          score -= 10;
        }
      } else {
        if (CountUsablePartyMons(battlerAtk) === 0 && d.atkAbility !== "ABILITY_SOUNDPROOF"
          && CountUsablePartyMons(battlerDef) >= 1)
          score -= 10;
        if ((G.statuses3[FOE(battlerAtk)] & C.STATUS3_PERISH_SONG)
          || AI_GetAbility(FOE(battlerAtk)) === "ABILITY_SOUNDPROOF")
          score -= 10;
      }
      break;
    case "EFFECT_SANDSTORM":
      if ((G.battleWeather & (C.WEATHER_SANDSTORM_ANY | C.WEATHER_PRIMAL_ANY))
        || PartnerMoveEffectIsWeather(d.battlerAtkPartner, d.partnerMove))
        score -= 8;
      break;
    case "EFFECT_SUNNY_DAY":
      if ((G.battleWeather & (C.WEATHER_SUN_ANY | C.WEATHER_PRIMAL_ANY))
        || PartnerMoveEffectIsWeather(d.battlerAtkPartner, d.partnerMove))
        score -= 8;
      break;
    case "EFFECT_RAIN_DANCE":
      if ((G.battleWeather & (C.WEATHER_RAIN_ANY | C.WEATHER_PRIMAL_ANY))
        || PartnerMoveEffectIsWeather(d.battlerAtkPartner, d.partnerMove))
        score -= 8;
      break;
    case "EFFECT_HAIL":
      if ((G.battleWeather & (C.WEATHER_HAIL_ANY | C.WEATHER_PRIMAL_ANY))
        || PartnerMoveEffectIsWeather(d.battlerAtkPartner, d.partnerMove))
        score -= 8;
      break;
    case "EFFECT_ATTRACT":
      if (!AI_CanBeInfatuated(battlerAtk, battlerDef, d.defAbility, battlerGender(battlerAtk), battlerGender(battlerDef)))
        score -= 10;
      break;
    case "EFFECT_SAFEGUARD":
      if ((G.sideStatuses[GetBattlerSide(battlerAtk)] & C.SIDE_STATUS_SAFEGUARD)
        || PartnerHasSameMoveEffectWithoutTarget(d.battlerAtkPartner, move, d.partnerMove))
        score -= 10;
      break;
    case "EFFECT_MAGNITUDE":
      if (d.defAbility === "ABILITY_LEVITATE")
        score -= 10;
      break;
    case "EFFECT_PARTING_SHOT":
      if (CountUsablePartyMons(battlerAtk) === 0)
        score -= 10;
      break;
    case "EFFECT_BATON_PASS":
      if (CountUsablePartyMons(battlerAtk) === 0)
        score -= 10;
      else if ((G.battleMons[battlerAtk].status2 & C.STATUS2_SUBSTITUTE)
        || (G.statuses3[battlerAtk] & (C.STATUS3_ROOTED | C.STATUS3_AQUA_RING | C.STATUS3_MAGNET_RISE | C.STATUS3_POWER_TRICK))
        || AnyStatIsRaised(battlerAtk))
        break;
      else
        score -= 6;
      break;
    case "EFFECT_HIT_ESCAPE":
      break;
    case "EFFECT_RAPID_SPIN":
      if ((G.battleMons[battlerAtk].status2 & C.STATUS2_WRAPPED) || (G.statuses3[battlerAtk] & C.STATUS3_LEECHSEED))
        break;
      if (!(G.sideStatuses[GetBattlerSide(battlerAtk)] & C.SIDE_STATUS_HAZARDS_ANY))
        score -= 6;
      break;
    case "EFFECT_BELLY_DRUM":
      if (d.atkAbility === "ABILITY_CONTRARY")
        score -= 10;
      else if (GetHealthPercentage(battlerAtk) <= 60)
        score -= 10;
      break;
    case "EFFECT_FUTURE_SIGHT":
      if ((G.sideStatuses[GetBattlerSide(battlerDef)] & C.SIDE_STATUS_FUTUREATTACK)
        || (G.sideStatuses[GetBattlerSide(battlerAtk)] & C.SIDE_STATUS_FUTUREATTACK))
        score -= 12;
      else
        score += 5;
      break;
    case "EFFECT_TELEPORT":
      score -= 10;
      break;
    case "EFFECT_FAKE_OUT":
      if (!G.disableStructs[battlerAtk].isFirstTurn) {
        score -= 30;
      } else if (move === "MOVE_FAKE_OUT") { // not First Impression
        if ((d.atkHoldEffect === "HOLD_EFFECT_CHOICE_BAND" || d.atkAbility === "ABILITY_GORILLA_TACTICS")
          && (CountUsablePartyMons(battlerDef) > 0
            || !CanIndexMoveFaintTarget(battlerAtk, battlerDef, G.ai.movesetIndex, 0))) {
          if (CountUsablePartyMons(battlerAtk) === 0)
            score -= 10;
        }
      }
      break;
    case "EFFECT_STOCKPILE":
      if (G.disableStructs[battlerAtk].stockpileCounter >= 3)
        score -= 10;
      break;
    case "EFFECT_SPIT_UP":
      if (G.disableStructs[battlerAtk].stockpileCounter <= 1)
        score -= 10;
      break;
    case "EFFECT_SWALLOW":
      if (G.disableStructs[battlerAtk].stockpileCounter === 0) {
        score -= 10;
      } else {
        if (AtMaxHp(battlerAtk))
          score -= 10;
        else if (GetHealthPercentage(battlerAtk) >= 80)
          score -= 5;
      }
      break;
    case "EFFECT_TORMENT":
      if ((G.battleMons[battlerDef].status2 & C.STATUS2_TORMENT)
        || DoesPartnerHaveSameMoveEffect(d.battlerAtkPartner, battlerDef, move, d.partnerMove)) {
        score -= 10;
        break;
      }
      if (C.B_MENTAL_HERB >= C.GEN_5 && d.defHoldEffect === "HOLD_EFFECT_MENTAL_HERB")
        score -= 6;
      break;
    case "EFFECT_WILL_O_WISP":
      if (!AI_CanBurn(battlerAtk, battlerDef, d.defAbility, d.battlerAtkPartner, move, d.partnerMove)
        || d.defAbility === "ABILITY_FLASH_FIRE")
        score -= 10;
      break;
    case "EFFECT_MEMENTO":
      if (CountUsablePartyMons(battlerAtk) === 0
        || DoesPartnerHaveSameMoveEffect(d.battlerAtkPartner, battlerDef, move, d.partnerMove))
        score -= 10;
      else if (!ShouldLowerStat(battlerDef, d.defAbility, STAT_ATK) || !ShouldLowerStat(battlerDef, d.defAbility, STAT_SPATK))
        score -= 10;
      break;
    case "EFFECT_FOLLOW_ME":
    case "EFFECT_HELPING_HAND":
      if (!isDoubleBattle
        || !IsBattlerAlive(d.battlerAtkPartner)
        || PartnerHasSameMoveEffectWithoutTarget(d.battlerAtkPartner, move, d.partnerMove)
        || (d.partnerMove !== "MOVE_NONE" && IS_MOVE_STATUS(d.partnerMove))
        || G.battleStruct.monToSwitchIntoId[d.battlerAtkPartner] !== PARTY_SIZE) // partner is switching out
        score -= 10;
      break;
    case "EFFECT_TRICK":
    case "EFFECT_KNOCK_OFF":
      if (d.defAbility === "ABILITY_STICKY_HOLD")
        score -= 10;
      break;
    case "EFFECT_INGRAIN":
      if (G.statuses3[battlerAtk] & C.STATUS3_ROOTED)
        score -= 10;
      break;
    case "EFFECT_AQUA_RING":
      if (G.statuses3[battlerAtk] & C.STATUS3_AQUA_RING)
        score -= 10;
      break;
    case "EFFECT_RECYCLE":
      if (GetUsedHeldItem(battlerAtk) === "ITEM_NONE" || G.battleMons[battlerAtk].item !== "ITEM_NONE")
        score -= 10;
      break;
    case "EFFECT_IMPRISON":
      if (G.statuses3[battlerAtk] & C.STATUS3_IMPRISONED_OTHERS)
        score -= 10;
      break;
    case "EFFECT_REFRESH":
      // Quirk: looks at the target's status, not the user's.
      if (!(G.battleMons[battlerDef].status1 & (C.STATUS1_PSN_ANY | C.STATUS1_BURN | C.STATUS1_PARALYSIS)))
        score -= 10;
      break;
    case "EFFECT_PSYCHO_SHIFT":
      // Quirk: every branch, including "can pass the status on", ends in -10, so Psycho Shift is always penalised.
      if ((G.battleMons[battlerAtk].status1 & C.STATUS1_PSN_ANY)
        && !AI_CanPoison(battlerAtk, battlerDef, d.defAbility, move, d.partnerMove))
        score -= 10;
      else if ((G.battleMons[battlerAtk].status1 & C.STATUS1_BURN)
        && !AI_CanBurn(battlerAtk, battlerDef, d.defAbility, d.battlerAtkPartner, move, d.partnerMove))
        score -= 10;
      else if ((G.battleMons[battlerAtk].status1 & C.STATUS1_PARALYSIS)
        && !AI_CanParalyze(battlerAtk, battlerDef, d.defAbility, move, d.partnerMove))
        score -= 10;
      else if ((G.battleMons[battlerAtk].status1 & C.STATUS1_SLEEP)
        && !AI_CanPutToSleep(battlerAtk, battlerDef, d.defAbility, move, d.partnerMove))
        score -= 10;
      else
        score -= 10;
      break;
    case "EFFECT_MUD_SPORT":
      if ((G.fieldStatuses & C.STATUS_FIELD_MUDSPORT)
        || PartnerHasSameMoveEffectWithoutTarget(d.battlerAtkPartner, move, d.partnerMove))
        score -= 10;
      break;
    case "EFFECT_WATER_SPORT":
      if ((G.fieldStatuses & C.STATUS_FIELD_WATERSPORT)
        || PartnerHasSameMoveEffectWithoutTarget(d.battlerAtkPartner, move, d.partnerMove))
        score -= 10;
      break;
    case "EFFECT_ABSORB":
      if (d.defAbility === "ABILITY_LIQUID_OOZE")
        score -= 6;
      break;
    case "EFFECT_STRENGTH_SAP":
      if (d.defAbility === "ABILITY_CONTRARY")
        score -= 10;
      else if (!ShouldLowerStat(battlerDef, d.defAbility, STAT_ATK))
        score -= 10;
      break;
    case "EFFECT_COPYCAT":
    case "EFFECT_MIRROR_MOVE":
      // Judged as the target's last move. Quirk: if that is 0xFFFF the game reads gBattleMoves out of bounds;
      // here it reads as an empty move.
      return AI_CheckBadMove(battlerAtk, battlerDef, predictedMove, score);
    case "EFFECT_FLOWER_SHIELD":
      if (!IS_BATTLER_OF_TYPE(battlerAtk, "Grass")
        && !(isDoubleBattle && IS_BATTLER_OF_TYPE(d.battlerAtkPartner, "Grass")))
        score -= 10;
      break;
    case "EFFECT_AROMATIC_MIST":
      if (!isDoubleBattle || G.battleMons[d.battlerAtkPartner].hp === 0
        || !BattlerStatCanRise(d.battlerAtkPartner, d.atkPartnerAbility, STAT_SPDEF))
        score -= 10;
      break;
    case "EFFECT_BIDE":
      if (!HasDamagingMove(battlerDef)
        || GetHealthPercentage(battlerAtk) < 30
        || (G.battleMons[battlerDef].status1 & (C.STATUS1_SLEEP | C.STATUS1_FREEZE)))
        score -= 10;
      break;
    case "EFFECT_HIT_SWITCH_TARGET":
      if (DoesPartnerHaveSameMoveEffect(d.battlerAtkPartner, battlerDef, move, d.partnerMove))
        score -= 10;
      else if (GetHealthPercentage(battlerDef) < 10 && GetBattlerSecondaryDamage(battlerDef))
        score -= 10;
      else if (G.statuses3[battlerDef] & C.STATUS3_PERISH_SONG)
        score -= 10;
      break;
    case "EFFECT_CONVERSION":
      if (IS_BATTLER_OF_TYPE(battlerAtk, gBattleMoves(G.battleMons[battlerAtk].moves[0]).type))
        score -= 10;
      break;
    case "EFFECT_REST":
    case "EFFECT_RESTORE_HP":
    case "EFFECT_SOFTBOILED":
    case "EFFECT_ROOST":
      // Rest first loses 10 if the user can't fall asleep, then continues like the other healing moves.
      if (moveEffect === "EFFECT_REST" && !AI_CanSleep(battlerAtk, d.atkAbility))
        score -= 10;
      if (AtMaxHp(battlerAtk))
        score -= 10;
      else if (GetHealthPercentage(battlerAtk) >= 90)
        score -= 9;
      break;
    case "EFFECT_MORNING_SUN":
    case "EFFECT_SYNTHESIS":
    case "EFFECT_MOONLIGHT":
      if (AI_WeatherHasEffect() && (G.battleWeather & (C.WEATHER_RAIN_ANY | C.WEATHER_SANDSTORM_ANY | C.WEATHER_HAIL_ANY)))
        score -= 3;
      else if (AtMaxHp(battlerAtk))
        score -= 10;
      else if (GetHealthPercentage(battlerAtk) >= 90)
        score -= 9;
      break;
    case "EFFECT_PURIFY":
      if (!(G.battleMons[battlerDef].status1 & C.STATUS1_ANY))
        score -= 10;
      else if (battlerDef === d.battlerAtkPartner)
        break;
      else if (AtMaxHp(battlerAtk))
        score -= 10;
      else if (GetHealthPercentage(battlerAtk) >= 90)
        score -= 8;
      break;
    case "EFFECT_SUPER_FANG":
      if (GetHealthPercentage(battlerDef) < 50)
        score -= 4;
      break;
    case "EFFECT_RECOIL_IF_MISS":
      if (d.atkAbility !== "ABILITY_MAGIC_GUARD" && accuracy < 75)
        score -= 6;
      break;
    case "EFFECT_RECOIL_25":
      if (d.atkAbility !== "ABILITY_MAGIC_GUARD" && d.atkAbility !== "ABILITY_ROCK_HEAD") {
        const recoilDmg = Math.max(1, idiv(G.ai.simulatedDmg[battlerAtk][battlerDef][G.ai.movesetIndex], 4));
        if (!ShouldUseRecoilMove(battlerAtk, battlerDef, recoilDmg, G.ai.movesetIndex))
          score -= 10;
        break;
      }
      break;
    case "EFFECT_RECOIL_33":
    case "EFFECT_RECOIL_33_STATUS":
      if (d.atkAbility !== "ABILITY_MAGIC_GUARD" && d.atkAbility !== "ABILITY_ROCK_HEAD") {
        const recoilDmg = Math.max(1, idiv(G.ai.simulatedDmg[battlerAtk][battlerDef][G.ai.movesetIndex], 3));
        if (!ShouldUseRecoilMove(battlerAtk, battlerDef, recoilDmg, G.ai.movesetIndex))
          score -= 10;
        break;
      }
      break;
    case "EFFECT_RECOIL_50":
      if (d.atkAbility !== "ABILITY_MAGIC_GUARD" && d.atkAbility !== "ABILITY_ROCK_HEAD") {
        const recoilDmg = Math.max(1, idiv(G.ai.simulatedDmg[battlerAtk][battlerDef][G.ai.movesetIndex], 2));
        if (!ShouldUseRecoilMove(battlerAtk, battlerDef, recoilDmg, G.ai.movesetIndex))
          score -= 10;
        break;
      }
      break;
    case "EFFECT_TEETER_DANCE":
      if (((G.battleMons[battlerDef].status2 & C.STATUS2_CONFUSION)
          || (!DoesBattlerIgnoreAbilityChecks(d.atkAbility, move) && d.defAbility === "ABILITY_OWN_TEMPO")
          || (IsBattlerGrounded(battlerDef) && (G.fieldStatuses & C.STATUS_FIELD_MISTY_TERRAIN))
          || DoesSubstituteBlockMove(battlerAtk, battlerDef, move))
        && ((G.battleMons[d.battlerDefPartner].status2 & C.STATUS2_CONFUSION)
          || (!DoesBattlerIgnoreAbilityChecks(d.atkAbility, move) && d.defPartnerAbility === "ABILITY_OWN_TEMPO")
          || (IsBattlerGrounded(d.battlerDefPartner) && (G.fieldStatuses & C.STATUS_FIELD_MISTY_TERRAIN))
          || DoesSubstituteBlockMove(battlerAtk, d.battlerDefPartner, move))) {
        score -= 10;
      }
      break;
    case "EFFECT_TRANSFORM":
      if ((G.battleMons[battlerAtk].status2 & C.STATUS2_TRANSFORMED)
        || (G.battleMons[battlerDef].status2 & (C.STATUS2_TRANSFORMED | C.STATUS2_SUBSTITUTE)))
        score -= 10;
      break;
    case "EFFECT_TWO_TURNS_ATTACK":
      if (d.atkHoldEffect !== "HOLD_EFFECT_POWER_HERB" && CanTargetFaintAi(battlerDef, battlerAtk))
        score -= 6;
      break;
    case "EFFECT_RECHARGE":
      if (d.defAbility === "ABILITY_WONDER_GUARD" && effectiveness < C.AI_EFFECTIVENESS_x2)
        score -= 10;
      else if (d.atkAbility !== "ABILITY_TRUANT"
        && !CanIndexMoveFaintTarget(battlerAtk, battlerDef, G.ai.movesetIndex, 0))
        score -= 2;
      break;
    case "EFFECT_SPITE":
    case "EFFECT_MIMIC":
      if (GetWhoStrikesFirst(battlerAtk, battlerDef, true) === 0) {
        if (G.lastMoves[battlerDef] === "MOVE_NONE" || G.lastMoves[battlerDef] === MOVE_UNAVAILABLE)
          score -= 10;
      } else if (predictedMove === "MOVE_NONE") {
        score -= 10;
      }
      break;
    case "EFFECT_METRONOME":
      break;
    case "EFFECT_ENDEAVOR":
    case "EFFECT_PAIN_SPLIT":
      if (G.battleMons[battlerAtk].hp > idiv(G.battleMons[battlerAtk].hp + G.battleMons[battlerDef].hp, 2))
        score -= 10;
      break;
    case "EFFECT_CONVERSION_2":
      break;
    case "EFFECT_LOCK_ON":
      if ((G.statuses3[battlerDef] & C.STATUS3_ALWAYS_HITS)
        || d.atkAbility === "ABILITY_NO_GUARD"
        || d.defAbility === "ABILITY_NO_GUARD"
        || DoesPartnerHaveSameMoveEffect(d.battlerAtkPartner, battlerDef, move, d.partnerMove))
        score -= 10;
      break;
    case "EFFECT_LASER_FOCUS":
      if (G.statuses3[battlerAtk] & C.STATUS3_LASER_FOCUS)
        score -= 10;
      else if (d.defAbility === "ABILITY_SHELL_ARMOR" || d.defAbility === "ABILITY_BATTLE_ARMOR")
        score -= 8;
      break;
    case "EFFECT_SKETCH":
      if (G.lastMoves[battlerDef] === "MOVE_NONE")
        score -= 10;
      break;
    case "EFFECT_DESTINY_BOND":
      // Quirk: checks Destiny Bond on the target, not on the user.
      if (G.battleMons[battlerDef].status2 & C.STATUS2_DESTINY_BOND)
        score -= 10;
      break;
    case "EFFECT_FALSE_SWIPE":
      break;
    case "EFFECT_HEAL_BELL":
      if (!AnyPartyMemberStatused(battlerAtk, moveHasFlag(move, "FLAG_SOUND"))
        || PartnerHasSameMoveEffectWithoutTarget(d.battlerAtkPartner, move, d.partnerMove))
        score -= 10;
      break;
    case "EFFECT_HIT_PREVENT_ESCAPE":
      break;
    case "EFFECT_ENDURE":
      if (G.battleMons[battlerAtk].hp === 1 || GetBattlerSecondaryDamage(battlerAtk))
        score -= 10;
      break;
    case "EFFECT_PROTECT": {
      let decreased = false;
      switch (move) {
        case "MOVE_QUICK_GUARD":
        case "MOVE_WIDE_GUARD":
        case "MOVE_CRAFTY_SHIELD":
          if (!isDoubleBattle) {
            score -= 10;
            decreased = true;
          }
          break;
        case "MOVE_MAT_BLOCK":
          if (!G.disableStructs[battlerAtk].isFirstTurn) {
            score -= 10;
            decreased = true;
          }
          break;
      }
      if (decreased)
        break;
      if (IsBattlerIncapacitated(battlerDef, d.defAbility)) {
        score -= 10;
        break;
      }
      if (move !== "MOVE_QUICK_GUARD" && move !== "MOVE_WIDE_GUARD" && move !== "MOVE_CRAFTY_SHIELD") {
        if (GetBattlerSecondaryDamage(battlerAtk) >= G.battleMons[battlerAtk].hp
          && d.defAbility !== "ABILITY_MOXIE"
          && d.defAbility !== "ABILITY_BEAST_BOOST") {
          score -= 10;
        } else if (G.disableStructs[battlerAtk].protectUses === 1 && G.rng.below(100, 50)) {
          if (!isDoubleBattle)
            score -= 6;
          else
            score -= 10;
        } else if (G.disableStructs[battlerAtk].protectUses >= 2) {
          score -= 10;
        }
      }
      break;
    }
    case "EFFECT_MIRACLE_EYE":
      if (G.statuses3[battlerDef] & C.STATUS3_MIRACLE_EYED)
        score -= 10;
      if (G.battleMons[battlerDef].statStages[STAT_EVASION] <= 4
        || !IS_BATTLER_OF_TYPE(battlerDef, "Dark")
        || DoesPartnerHaveSameMoveEffect(d.battlerAtkPartner, battlerDef, move, d.partnerMove))
        score -= 9;
      break;
    case "EFFECT_BURN_UP":
      if (!IS_BATTLER_OF_TYPE(battlerAtk, "Fire"))
        score -= 10;
      break;
    case "EFFECT_DEFOG":
      if ((G.sideStatuses[GetBattlerSide(battlerDef)]
          & (C.SIDE_STATUS_REFLECT | C.SIDE_STATUS_LIGHTSCREEN | C.SIDE_STATUS_AURORA_VEIL | C.SIDE_STATUS_SAFEGUARD
            | C.SIDE_STATUS_MIST))
        || G.sideTimers[GetBattlerSide(battlerDef)].auroraVeilTimer !== 0
        || (G.sideStatuses[GetBattlerSide(battlerAtk)] & C.SIDE_STATUS_HAZARDS_ANY)) {
        if (PartnerHasSameMoveEffectWithoutTarget(d.battlerAtkPartner, move, d.partnerMove)) {
          score -= 10;
          break;
        }
      }
      if (G.sideStatuses[GetBattlerSide(battlerDef)] & C.SIDE_STATUS_HAZARDS_ANY) {
        score -= 10;
        break;
      }
      if (isDoubleBattle) {
        // Quirk: GetWhoStrikesFirst returns 1 when the *user* moves first, the opposite of what the check means.
        if (IsHazardMoveEffect(gBattleMoves(d.partnerMove).effect)
          && GetWhoStrikesFirst(d.battlerAtkPartner, battlerAtk, false)) {
          score -= 10;
          break;
        }
      }
      if (G.battleMons[battlerDef].statStages[STAT_EVASION] === MIN_STAT_STAGE
        || (d.defAbility === "ABILITY_CONTRARY" && !IsTargetingPartner(battlerAtk, battlerDef)))
        score -= 10;
      break;
    case "EFFECT_PSYCH_UP":
      score = hazeStatChecks(battlerAtk, battlerDef, score);
      break;
    case "EFFECT_SPECTRAL_THIEF":
      break;
    case "EFFECT_SOLARBEAM":
      if (d.atkHoldEffect === "HOLD_EFFECT_POWER_HERB"
        || (AI_WeatherHasEffect() && (G.battleWeather & C.WEATHER_SUN_ANY)
          && d.atkHoldEffect !== "HOLD_EFFECT_UTILITY_UMBRELLA")
        || d.atkAbility === "ABILITY_CHLOROPLAST")
        break;
      if (CanTargetFaintAi(battlerDef, battlerAtk))
        score -= 4;
      score -= 10;
      break;
    case "EFFECT_SEMI_INVULNERABLE":
      if (predictedMove !== "MOVE_NONE"
        && GetWhoStrikesFirst(battlerAtk, battlerDef, true) === 1
        && gBattleMoves(predictedMove).effect === "EFFECT_SEMI_INVULNERABLE")
        score -= 10;
      if (BattlerWillFaintFromWeather(battlerAtk, d.atkAbility) && (move === "MOVE_FLY" || move === "MOVE_BOUNCE"))
        score -= 10;
      break;
    case "EFFECT_HEALING_WISH":
      if (CountUsablePartyMons(battlerAtk) === 0
        || DoesPartnerHaveSameMoveEffect(d.battlerAtkPartner, battlerDef, move, d.partnerMove))
        score -= 10;
      else if (IsPartyFullyHealedExceptBattler(battlerAtk))
        score -= 10;
      break;
    case "EFFECT_FINAL_GAMBIT":
      if (CountUsablePartyMons(battlerAtk) === 0
        || DoesPartnerHaveSameMoveEffect(d.battlerAtkPartner, battlerDef, move, d.partnerMove))
        score -= 10;
      break;
    case "EFFECT_NATURE_POWER":
      return AI_CheckBadMove(battlerAtk, battlerDef, GetNaturePowerMove(), score);
    case "EFFECT_TAUNT":
      if (G.disableStructs[battlerDef].tauntTimer > 0
        || DoesPartnerHaveSameMoveEffect(d.battlerAtkPartner, battlerDef, move, d.partnerMove))
        score--;
      break;
    case "EFFECT_BESTOW":
      if (d.atkHoldEffect === "HOLD_EFFECT_NONE"
        || !CanBattlerGetOrLoseItem(battlerAtk, G.battleMons[battlerAtk].item))
        score -= 10;
      break;
    case "EFFECT_ROLE_PLAY":
      if (d.atkAbility === d.defAbility
        || d.defAbility === "ABILITY_NONE"
        || IsRolePlayBannedAbilityAtk(d.atkAbility)
        || IsRolePlayBannedAbility(d.defAbility))
        score -= 10;
      else if (IsAbilityOfRating(d.atkAbility, 5))
        score -= 4;
      break;
    case "EFFECT_WISH":
      if (G.wishFutureKnock.wishCounter[battlerAtk] !== 0)
        score -= 10;
      break;
    case "EFFECT_ASSIST":
      if (CountUsablePartyMons(battlerAtk) === 0)
        score -= 10;
      break;
    case "EFFECT_MAGIC_COAT":
      if (!TestMoveFlagsInMoveset(battlerDef, "FLAG_MAGIC_COAT_AFFECTED"))
        score -= 10;
      break;
    case "EFFECT_BELCH":
      if (ItemId_GetPocket(GetUsedHeldItem(battlerAtk)) !== "POCKET_BERRIES")
        score -= 10;
      break;
    case "EFFECT_YAWN":
      if (G.statuses3[battlerDef] & C.STATUS3_YAWN)
        score -= 10;
      else if (!AI_CanPutToSleep(battlerAtk, battlerDef, d.defAbility, move, d.partnerMove))
        score -= 10;
      break;
    case "EFFECT_SKILL_SWAP":
      if (d.atkAbility === "ABILITY_NONE" || d.defAbility === "ABILITY_NONE"
        || IsSkillSwapBannedAbility(d.atkAbility) || IsSkillSwapBannedAbility(d.defAbility))
        score -= 10;
      break;
    case "EFFECT_WORRY_SEED":
      if (d.defAbility === "ABILITY_INSOMNIA" || IsWorrySeedBannedAbility(d.defAbility))
        score -= 10;
      break;
    case "EFFECT_GASTRO_ACID":
      if ((G.statuses3[battlerDef] & C.STATUS3_GASTRO_ACID) || IsGastroAcidBannedAbility(d.defAbility))
        score -= 10;
      break;
    case "EFFECT_ENTRAINMENT":
      if (d.atkAbility === "ABILITY_NONE"
        || IsEntrainmentBannedAbilityAttacker(d.atkAbility)
        || IsEntrainmentTargetOrSimpleBeamBannedAbility(d.defAbility))
        score -= 10;
      break;
    case "EFFECT_CORE_ENFORCER":
      break;
    case "EFFECT_SIMPLE_BEAM":
      if (d.defAbility === "ABILITY_SIMPLE" || IsEntrainmentTargetOrSimpleBeamBannedAbility(d.defAbility))
        score -= 10;
      break;
    case "EFFECT_SNATCH":
      if (!TestMoveFlagsInMoveset(battlerDef, "FLAG_SNATCH_AFFECTED")
        || PartnerHasSameMoveEffectWithoutTarget(d.battlerAtkPartner, move, d.partnerMove))
        score -= 10;
      break;
    case "EFFECT_POWER_TRICK":
      if (IsTargetingPartner(battlerAtk, battlerDef))
        score -= 10;
      else if (G.battleMons[battlerAtk].defense >= G.battleMons[battlerAtk].attack
        && !HasMoveWithSplit(battlerAtk, "SPLIT_PHYSICAL"))
        score -= 10;
      break;
    case "EFFECT_POWER_SWAP":
      if (IsTargetingPartner(battlerAtk, battlerDef))
        score -= 10;
      else if (G.battleMons[battlerAtk].statStages[STAT_ATK] >= G.battleMons[battlerDef].statStages[STAT_ATK]
        && G.battleMons[battlerAtk].statStages[STAT_SPATK] >= G.battleMons[battlerDef].statStages[STAT_SPATK])
        score -= 10;
      break;
    case "EFFECT_GUARD_SWAP":
      if (IsTargetingPartner(battlerAtk, battlerDef))
        score -= 10;
      else if (G.battleMons[battlerAtk].statStages[STAT_DEF] >= G.battleMons[battlerDef].statStages[STAT_DEF]
        && G.battleMons[battlerAtk].statStages[STAT_SPDEF] >= G.battleMons[battlerDef].statStages[STAT_SPDEF])
        score -= 10;
      break;
    case "EFFECT_SPEED_SWAP":
      if (IsTargetingPartner(battlerAtk, battlerDef)) {
        score -= 10;
      } else {
        if ((G.fieldStatuses & C.STATUS_FIELD_TRICK_ROOM)
          && G.battleMons[battlerAtk].speed <= G.battleMons[battlerDef].speed)
          score -= 10;
        else if (G.battleMons[battlerAtk].speed >= G.battleMons[battlerDef].speed)
          score -= 10;
      }
      break;
    case "EFFECT_HEART_SWAP":
      if (IsTargetingPartner(battlerAtk, battlerDef)) {
        score -= 10;
      } else {
        const atkPositiveStages = CountPositiveStatStages(battlerAtk);
        const atkNegativeStages = CountNegativeStatStages(battlerAtk);
        const defPositiveStages = CountPositiveStatStages(battlerDef);
        const defNegativeStages = CountNegativeStatStages(battlerDef);
        if (atkPositiveStages >= defPositiveStages && atkNegativeStages <= defNegativeStages)
          score -= 10;
      }
      break;
    case "EFFECT_POWER_SPLIT":
      if (IsTargetingPartner(battlerAtk, battlerDef)) {
        score -= 10;
      } else {
        // Quirk: the stats are cut to u8, so anything above 255 wraps around.
        const atkAttack = toU8(G.battleMons[battlerAtk].attack);
        const defAttack = toU8(G.battleMons[battlerDef].attack);
        const atkSpAttack = toU8(G.battleMons[battlerAtk].spAttack);
        const defSpAttack = toU8(G.battleMons[battlerDef].spAttack);
        if (atkAttack + atkSpAttack >= defAttack + defSpAttack)
          score -= 10;
      }
      break;
    case "EFFECT_GUARD_SPLIT":
      if (IsTargetingPartner(battlerAtk, battlerDef)) {
        score -= 10;
      } else {
        // Quirk: u8 stats, as for Power Split.
        const atkDefense = toU8(G.battleMons[battlerAtk].defense);
        const defDefense = toU8(G.battleMons[battlerDef].defense);
        const atkSpDefense = toU8(G.battleMons[battlerAtk].spDefense);
        const defSpDefense = toU8(G.battleMons[battlerDef].spDefense);
        if (atkDefense + atkSpDefense >= defDefense + defSpDefense)
          score -= 10;
      }
      break;
    case "EFFECT_ME_FIRST":
      if (predictedMove !== "MOVE_NONE") {
        if (GetWhoStrikesFirst(battlerAtk, battlerDef, true) === 1)
          score -= 10;
        else
          return AI_CheckBadMove(battlerAtk, battlerDef, predictedMove, score);
      } else {
        score -= 10;
      }
      break;
    case "EFFECT_NATURAL_GIFT":
      if (d.atkAbility === "ABILITY_KLUTZ"
        || (G.fieldStatuses & C.STATUS_FIELD_MAGIC_ROOM)
        || ItemId_GetPocket(G.battleMons[battlerAtk].item) !== "POCKET_BERRIES") // GetPocketByItemId
        score -= 10;
      break;
    case "EFFECT_GRASSY_TERRAIN":
      if (PartnerMoveEffectIsTerrain(d.battlerAtkPartner, d.partnerMove)
        || (G.fieldStatuses & C.STATUS_FIELD_GRASSY_TERRAIN))
        score -= 20;
      break;
    case "EFFECT_ELECTRIC_TERRAIN":
      if (PartnerMoveEffectIsTerrain(d.battlerAtkPartner, d.partnerMove)
        || (G.fieldStatuses & C.STATUS_FIELD_ELECTRIC_TERRAIN))
        score -= 20;
      break;
    case "EFFECT_PSYCHIC_TERRAIN":
      if (PartnerMoveEffectIsTerrain(d.battlerAtkPartner, d.partnerMove)
        || (G.fieldStatuses & C.STATUS_FIELD_PSYCHIC_TERRAIN))
        score -= 20;
      break;
    case "EFFECT_MISTY_TERRAIN":
      if (PartnerMoveEffectIsTerrain(d.battlerAtkPartner, d.partnerMove)
        || (G.fieldStatuses & C.STATUS_FIELD_MISTY_TERRAIN))
        score -= 20;
      break;
    case "EFFECT_PLEDGE":
      if (isDoubleBattle && G.battleMons[d.battlerAtkPartner].hp > 0) {
        if (d.partnerMove !== "MOVE_NONE"
          && gBattleMoves(d.partnerMove).effect === "EFFECT_PLEDGE"
          && move !== d.partnerMove) {
          if (G.battleMons[d.battlerAtkPartner].status1 & (C.STATUS1_SLEEP | C.STATUS1_FREEZE))
            score -= 10;
        }
      }
      break;
    case "EFFECT_TRICK_ROOM":
      if (PartnerMoveIs(d.battlerAtkPartner, d.partnerMove, "MOVE_TRICK_ROOM")) {
        score -= 10;
      } else if (G.fieldStatuses & C.STATUS_FIELD_TRICK_ROOM) {
        if (GetBattlerSideSpeedAverage(battlerAtk) < GetBattlerSideSpeedAverage(battlerDef))
          score -= 10;
      } else {
        if (GetBattlerSideSpeedAverage(battlerAtk) >= GetBattlerSideSpeedAverage(battlerDef))
          score -= 10;
      }
      break;
    case "EFFECT_MAGIC_ROOM":
      if ((G.fieldStatuses & C.STATUS_FIELD_MAGIC_ROOM)
        || PartnerMoveIsSameNoTarget(d.battlerAtkPartner, move, d.partnerMove))
        score -= 10;
      break;
    case "EFFECT_WONDER_ROOM":
      if ((G.fieldStatuses & C.STATUS_FIELD_WONDER_ROOM)
        || PartnerMoveIsSameNoTarget(d.battlerAtkPartner, move, d.partnerMove))
        score -= 10;
      break;
    case "EFFECT_GRAVITY":
      if (((G.fieldStatuses & C.STATUS_FIELD_GRAVITY)
          && !IS_BATTLER_OF_TYPE(battlerAtk, "Flying")
          && d.atkHoldEffect !== "HOLD_EFFECT_AIR_BALLOON")
        || PartnerMoveIsSameNoTarget(d.battlerAtkPartner, move, d.partnerMove))
        score -= 10;
      break;
    case "EFFECT_ION_DELUGE":
      if ((G.fieldStatuses & C.STATUS_FIELD_ION_DELUGE)
        || PartnerMoveIsSameNoTarget(d.battlerAtkPartner, move, d.partnerMove))
        score -= 10;
      break;
    case "EFFECT_FLING":
      if (!CanFling(battlerAtk))
        score -= 10;
      break;
    case "EFFECT_EMBARGO":
      if (d.defAbility === "ABILITY_KLUTZ"
        || (G.fieldStatuses & C.STATUS_FIELD_MAGIC_ROOM)
        || G.disableStructs[battlerDef].embargoTimer !== 0
        || PartnerMoveIsSameAsAttacker(d.battlerAtkPartner, battlerDef, move, d.partnerMove))
        score -= 10;
      break;
    case "EFFECT_POWDER":
      if (!HasMoveWithType(battlerDef, "Fire")
        || PartnerMoveIsSameAsAttacker(d.battlerAtkPartner, battlerDef, move, d.partnerMove))
        score -= 10;
      break;
    case "EFFECT_TELEKINESIS":
      if ((G.statuses3[battlerDef] & (C.STATUS3_TELEKINESIS | C.STATUS3_ROOTED | C.STATUS3_SMACKED_DOWN))
        || (G.fieldStatuses & C.STATUS_FIELD_GRAVITY)
        || d.defHoldEffect === "HOLD_EFFECT_IRON_BALL"
        || IsTelekinesisBannedSpecies(G.battleMons[battlerDef].species)
        || PartnerMoveIsSameAsAttacker(d.battlerAtkPartner, battlerDef, move, d.partnerMove))
        score -= 10;
      break;
    case "EFFECT_THROAT_CHOP":
      break;
    case "EFFECT_HEAL_BLOCK":
      if (G.disableStructs[battlerDef].healBlockTimer !== 0
        || PartnerMoveIsSameAsAttacker(d.battlerAtkPartner, battlerDef, move, d.partnerMove))
        score -= 10;
      break;
    case "EFFECT_SOAK":
      if (PartnerMoveIsSameAsAttacker(d.battlerAtkPartner, battlerDef, move, d.partnerMove)
        || (G.battleMons[battlerDef].type1 === "Water"
          && G.battleMons[battlerDef].type2 === "Water"
          && G.battleMons[battlerDef].type3 === "Mystery"))
        score -= 10;
      break;
    case "EFFECT_THIRD_TYPE":
      switch (move) {
        case "MOVE_TRICK_OR_TREAT":
          if (IS_BATTLER_OF_TYPE(battlerDef, "Ghost")
            || PartnerMoveIsSameAsAttacker(d.battlerAtkPartner, battlerDef, move, d.partnerMove))
            score -= 10;
          break;
        case "MOVE_FORESTS_CURSE":
          if (IS_BATTLER_OF_TYPE(battlerDef, "Grass")
            || PartnerMoveIsSameAsAttacker(d.battlerAtkPartner, battlerDef, move, d.partnerMove))
            score -= 10;
          break;
      }
      break;
    case "EFFECT_HIT_ENEMY_HEAL_ALLY": // Pollen Puff
    case "EFFECT_HEAL_PULSE": // and Floral Healing
      // Pollen Puff on an ally is judged as a heal; on a foe it continues like Heal Pulse.
      // Quirk: partner targets already returned early above, so Pollen Puff always gets -10 here.
      if (moveEffect === "EFFECT_HIT_ENEMY_HEAL_ALLY" && IsTargetingPartner(battlerAtk, battlerDef)) {
        if (AtMaxHp(battlerDef))
          score -= 10;
        else if (G.battleMons[battlerDef].hp > idiv(G.battleMons[battlerDef].maxHP, 2))
          score -= 5;
        break;
      }
      if (!IsTargetingPartner(battlerAtk, battlerDef)) {
        score -= 10;
      } else {
        if (AtMaxHp(battlerDef))
          score -= 10;
        else if (G.battleMons[battlerDef].hp > idiv(G.battleMons[battlerDef].maxHP, 2))
          score -= 5;
      }
      break;
    case "EFFECT_ELECTRIFY":
      if (GetWhoStrikesFirst(battlerAtk, battlerDef, true) === 0
        || PartnerMoveIsSameAsAttacker(d.battlerAtkPartner, battlerDef, move, d.partnerMove))
        score -= 10;
      break;
    case "EFFECT_TOPSY_TURVY":
      if (!IsTargetingPartner(battlerAtk, battlerDef)) {
        const targetPositiveStages = toU8(CountPositiveStatStages(battlerDef));
        const targetNegativeStages = toU8(CountNegativeStatStages(battlerDef));
        if (targetPositiveStages === 0
          || PartnerMoveIsSameAsAttacker(d.battlerAtkPartner, battlerDef, move, d.partnerMove))
          score -= 10;
        else if (targetNegativeStages < targetPositiveStages)
          score -= 5;
      }
      break;
    case "EFFECT_FAIRY_LOCK":
      if ((G.fieldStatuses & C.STATUS_FIELD_FAIRY_LOCK)
        || PartnerMoveIsSameNoTarget(d.battlerAtkPartner, move, d.partnerMove))
        score -= 10;
      break;
    case "EFFECT_DO_NOTHING":
      score -= 10;
      break;
    case "EFFECT_INSTRUCT": {
      let instructedMove: string;
      if (GetWhoStrikesFirst(battlerAtk, battlerDef, true) === 1)
        instructedMove = predictedMove;
      else
        instructedMove = G.lastMoves[battlerDef];

      if (instructedMove === "MOVE_NONE"
        || IsInstructBannedMove(instructedMove)
        || MoveRequiresRecharging(instructedMove)
        || MoveCallsOtherMove(instructedMove)
        || (G.lockedMoves[battlerDef] !== "MOVE_NONE" && G.lockedMoves[battlerDef] !== MOVE_UNAVAILABLE)
        || (G.battleMons[battlerDef].status2 & C.STATUS2_MULTIPLETURNS)
        || PartnerMoveIsSameAsAttacker(d.battlerAtkPartner, battlerDef, move, d.partnerMove)) {
        score -= 10;
      } else if (isDoubleBattle) {
        if (!IsTargetingPartner(battlerAtk, battlerDef))
          score -= 10;
      } else {
        // Quirk: MOVE_TARGET_SELECTED is 0, so ordinary single-target moves don't match the mask and only get -5.
        if ((targetBits(instructedMove) & (C.MOVE_TARGET_SELECTED | C.MOVE_TARGET_DEPENDS | C.MOVE_TARGET_RANDOM
            | C.MOVE_TARGET_BOTH | C.MOVE_TARGET_FOES_AND_ALLY | C.MOVE_TARGET_OPPONENTS_FIELD))
          && instructedMove !== "MOVE_MIND_BLOWN" && instructedMove !== "MOVE_STEEL_BEAM")
          score -= 10;
        else if (instructedMove !== "MOVE_MIND_BLOWN")
          score -= 5;
      }
      break;
    }
    case "EFFECT_QUASH":
      if (!isDoubleBattle
        || GetWhoStrikesFirst(battlerAtk, battlerDef, true) === 1
        || PartnerMoveIsSameAsAttacker(d.battlerAtkPartner, battlerDef, move, d.partnerMove))
        score -= 10;
      break;
    case "EFFECT_AFTER_YOU":
      if (!IsTargetingPartner(battlerAtk, battlerDef)
        || !isDoubleBattle
        || GetWhoStrikesFirst(battlerAtk, battlerDef, true) === 1
        || PartnerMoveIsSameAsAttacker(d.battlerAtkPartner, battlerDef, move, d.partnerMove))
        score -= 10;
      break;
    case "EFFECT_SUCKER_PUNCH":
      if (predictedMove !== "MOVE_NONE") {
        if (G.rng.below(100, 50)) // random chance to look elsewhere
          score -= 5;
        if (IS_MOVE_STATUS(predictedMove) || GetWhoStrikesFirst(battlerAtk, battlerDef, true) === 1)
          score -= 10;
      }
      break;
    case "EFFECT_TAILWIND":
      if (G.sideTimers[GetBattlerSide(battlerAtk)].tailwindTimer !== 0
        || PartnerMoveIs(d.battlerAtkPartner, d.partnerMove, "MOVE_TAILWIND")
        || ((G.fieldStatuses & C.STATUS_FIELD_TRICK_ROOM) && G.fieldTimers.trickRoomTimer > 1))
        score -= 10;
      break;
    case "EFFECT_LUCKY_CHANT":
      if (G.sideTimers[GetBattlerSide(battlerAtk)].luckyChantTimer !== 0
        || PartnerMoveIsSameNoTarget(d.battlerAtkPartner, move, d.partnerMove))
        score -= 10;
      break;
    case "EFFECT_MAGNET_RISE":
      if ((G.fieldStatuses & C.STATUS_FIELD_GRAVITY)
        || G.disableStructs[battlerAtk].magnetRiseTimer !== 0
        || d.atkHoldEffect === "HOLD_EFFECT_IRON_BALL"
        || (G.statuses3[battlerAtk] & (C.STATUS3_ROOTED | C.STATUS3_MAGNET_RISE | C.STATUS3_SMACKED_DOWN))
        || !IsBattlerGrounded(battlerAtk))
        score -= 10;
      break;
    case "EFFECT_CAMOUFLAGE":
      if (!CanCamouflage(battlerAtk))
        score -= 10;
      break;
    case "EFFECT_LAST_RESORT":
      if (!CanUseLastResort(battlerAtk))
        score -= 10;
      break;
    case "EFFECT_SYNCHRONOISE":
      if (d.defHoldEffect === "HOLD_EFFECT_RING_TARGET"
        || IS_BATTLER_OF_TYPE(battlerDef, G.battleMons[battlerAtk].type1)
        || IS_BATTLER_OF_TYPE(battlerDef, G.battleMons[battlerAtk].type2)
        || IS_BATTLER_OF_TYPE(battlerDef, G.battleMons[battlerAtk].type3))
        break;
      else
        score -= 10;
      break;
    case "EFFECT_ERUPTION":
      if (effectiveness <= C.AI_EFFECTIVENESS_x0_5)
        score--;
      if (GetHealthPercentage(battlerDef) < 50)
        score--;
      break;
    case "EFFECT_VITAL_THROW":
      // Vital Throw moves last: a fast, weakened user would give up its speed.
      if (IsAiFaster(C.AI_CHECK_FASTER) && GetHealthPercentage(battlerAtk) < 40)
        score--;
      break;
    case "EFFECT_FLAIL":
      if (GetWhoStrikesFirst(battlerAtk, battlerDef, true) === 1 || GetHealthPercentage(battlerAtk) > 50)
        score -= 4;
      break;
  }

  if (score < 0)
    score = 0;

  return score;
}
