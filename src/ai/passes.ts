// Score passes from battle_ai_main.c other than AI_CheckBadMove / AI_CheckViability.
// Each pass is (battlerAtk, battlerDef, move, score) => new score, run once per move for each AI flag set.
// Not modelled: AI_Flee, AI_Watch, AI_Roaming, AI_Safari and AI_FirstBattle (roaming / Safari / first-battle
// logic; trainers never use them).

import {
  GetMovePriority, GetWhoStrikesFirst, IS_BATTLER_OF_TYPE, IsAbilityOnField, IsBattlerGrounded,
  SetTypeBeforeUsingMove,
} from "./bridge.ts";
import { gBattleMoves, moveHasFlag } from "./data.ts";
import {
  BATTLE_PARTNER, C, FOE, G, IsBattlerAlive, MAX_STAT_STAGE, STAT_ATK, STAT_SPATK, STAT_SPEED,
} from "./state.ts";
import {
  AI_CanBeConfused, AI_GetAbility, AI_GetHoldEffect, AI_GetMoveEffectiveness, BattlerStatCanRise,
  CanIndexMoveFaintTarget, CanTargetFaintAi, CountUsablePartyMons, DoesBattlerIgnoreAbilityChecks, GetAbilityRating,
  GetHealthPercentage, GetMoveDamageResult, HasDamagingMove, HasMove, HasMoveEffect, HasMoveWithLowAccuracy,
  HasMoveWithSplit, HasMoveWithType, HasTrappingMoveEffect, IncreaseStatUpScore, IsAbilityOfRating, IsAiFaster,
  IsAttackBoostMoveEffect, IsBattlerTrapped, IsStatLoweringEffect, IsStatRaisingEffect, IsTargetingPartner,
  IsTrappingMoveEffect, IsUngroundingEffect, ShouldSetHail, ShouldSetRain, ShouldSetSandstorm, ShouldSetSun,
} from "./util.ts";

/** NUM_BATTLE_STATS is NUM_STATS + 2 in the game (constants.json reads the macro wrong). */
const NUM_BATTLE_STATS = 8;

const IS_MOVE_STATUS = (move: string) => gBattleMoves(move).split === "SPLIT_STATUS";

/** GET_MOVE_TYPE: the type SetTypeBeforeUsingMove picked, else the move's own. */
const GET_MOVE_TYPE = (move: string) => G.battleStruct.dynamicMoveType || gBattleMoves(move).type;

/** WEATHER_HAS_EFFECT */
const WEATHER_HAS_EFFECT = () => !IsAbilityOnField("ABILITY_CLOUD_NINE") && !IsAbilityOnField("ABILITY_AIR_LOCK");

/** gBattleMoves[move].target as its numeric bit, for `target & (...)` tests. */
const targetBits = (move: string) => (C as unknown as Record<string, number>)[gBattleMoves(move).target] ?? 0;
const MULTI_TARGET = () => C.MOVE_TARGET_BOTH | C.MOVE_TARGET_FOES_AND_ALLY;

/** AI_FLAG_TRY_TO_FAINT */
export function AI_TryToFaint(battlerAtk: number, battlerDef: number, move: string, score: number): number {
  if (IsTargetingPartner(battlerAtk, battlerDef)) return score;
  if (gBattleMoves(move).power === 0) return score;

  if (CanIndexMoveFaintTarget(battlerAtk, battlerDef, G.ai.movesetIndex, 0)
    && gBattleMoves(move).effect !== "EFFECT_EXPLOSION") {
    // A KO: better if we move first (or have priority).
    if (GetWhoStrikesFirst(battlerAtk, battlerDef, true) === 0 || GetMovePriority(battlerAtk, move) > 0) score += 4;
    else score += 2;
  } else {
    if (moveHasFlag(move, "FLAG_HIGH_CRIT")) score += 2;
    if (GetMoveDamageResult(move) === C.MOVE_POWER_WEAK) score--;
    if (GetMoveDamageResult(move) === C.MOVE_POWER_BEST) score++;

    switch (AI_GetMoveEffectiveness(move, battlerAtk, battlerDef)) {
      case C.AI_EFFECTIVENESS_x4:
        // Strong winds take a Flying weakness away: count x4 as x2.
        if (WEATHER_HAS_EFFECT() && G.battleWeather & C.WEATHER_STRONG_WINDS && IS_BATTLER_OF_TYPE(battlerDef, "Flying"))
          score += 2;
        else score += 4;
        break;
      case C.AI_EFFECTIVENESS_x2:
        if (WEATHER_HAS_EFFECT() && G.battleWeather & C.WEATHER_STRONG_WINDS && IS_BATTLER_OF_TYPE(battlerDef, "Flying"))
          break;
        score += 2;
        break;
    }
  }

  // In danger: slower and the target can KO us.
  if (!IsAiFaster(C.AI_CHECK_FASTER) && CanTargetFaintAi(battlerDef, battlerAtk)) {
    if (GetMoveDamageResult(move) !== C.MOVE_POWER_BEST) score--;
    else score++;
  }
  return score;
}

/** AI_FLAG_DOUBLE_BATTLE */
export function AI_DoubleBattle(battlerAtk: number, battlerDef: number, move: string, score: number): number {
  const effect = gBattleMoves(move).effect;
  const battlerAtkPartner = G.ai.data.battlerAtkPartner;
  const atkPartnerAbility = G.ai.data.atkPartnerAbility;
  const atkPartnerHoldEffect = G.ai.data.atkPartnerHoldEffect;
  const partnerMove = G.ai.data.partnerMove;
  const partnerProtecting = gBattleMoves(partnerMove).effect === "EFFECT_PROTECT";
  const attackerHasBadAbility = GetAbilityRating(G.ai.data.atkAbility) < 0;
  const partnerHasBadAbility = GetAbilityRating(atkPartnerAbility) < 0;
  const predictedMove = G.lastMoves[battlerDef];

  SetTypeBeforeUsingMove(move, battlerAtk);
  const moveType = GET_MOVE_TYPE(move);

  // What the partner is doing this turn.
  if (partnerMove !== "MOVE_NONE") {
    switch (gBattleMoves(partnerMove).effect) {
      case "EFFECT_HELPING_HAND":
        // Quirk: rewards *status* moves when the partner uses Helping Hand (looks inverted).
        if (IS_MOVE_STATUS(move)) score += 5;
        break;
      case "EFFECT_PERISH_SONG":
        if (!(G.battleMons[battlerDef].status2 & (C.STATUS2_ESCAPE_PREVENTION | C.STATUS2_WRAPPED))) {
          if (IsTrappingMoveEffect(effect) || predictedMove === "MOVE_INGRAIN") score++;
        }
        break;
      case "EFFECT_ALWAYS_CRIT":
        // Partner crits us on purpose: we have Anger Point.
        if (G.ai.data.atkAbility === "ABILITY_ANGER_POINT") {
          if (GetWhoStrikesFirst(battlerAtk, battlerAtkPartner, true) === 1) {
            if (IsAttackBoostMoveEffect(effect)) score -= 3;
            if (!IS_MOVE_STATUS(move) && targetBits(move) & MULTI_TARGET()) score += 3;
          }
        }
        break;
    }
  }

  // Our effect relative to the partner.
  switch (effect) {
    case "EFFECT_HELPING_HAND":
      if (partnerMove !== "MOVE_NONE" && !HasDamagingMove(battlerAtkPartner)) score -= 5;
      break;
    case "EFFECT_PERISH_SONG":
      if (partnerMove !== "MOVE_NONE" && HasTrappingMoveEffect(battlerAtkPartner)) score++;
      break;
    case "EFFECT_MAGNET_RISE":
      if (IsBattlerGrounded(battlerAtk)
        && (HasMove(battlerAtkPartner, "MOVE_EARTHQUAKE") || HasMove(battlerAtkPartner, "MOVE_MAGNITUDE"))
        && AI_GetMoveEffectiveness("MOVE_EARTHQUAKE", battlerAtk, battlerAtkPartner) !== C.AI_EFFECTIVENESS_x0)
        return score + 2;
      break;
  }

  // Weather the partner likes.
  switch (effect) {
    case "EFFECT_SANDSTORM":
      if (ShouldSetSandstorm(battlerAtkPartner, atkPartnerAbility, atkPartnerHoldEffect)) return score + 1;
      break;
    case "EFFECT_RAIN_DANCE":
      if (ShouldSetRain(battlerAtkPartner, atkPartnerAbility, atkPartnerHoldEffect)) return score + 1;
      break;
    case "EFFECT_SUNNY_DAY":
      if (ShouldSetSun(battlerAtkPartner, atkPartnerAbility, atkPartnerHoldEffect)) return score + 1;
      break;
    case "EFFECT_HAIL":
      if (IsBattlerAlive(battlerAtkPartner) && ShouldSetHail(battlerAtkPartner, atkPartnerAbility, atkPartnerHoldEffect))
        return score + 2;
      break;
  }

  if (IsTargetingPartner(battlerAtk, battlerDef)) {
    if (GetMoveDamageResult(move) === C.MOVE_POWER_WEAK) {
      // Hitting the partner into its own ability.
      if (!partnerProtecting && gBattleMoves(move).target !== "MOVE_TARGET_BOTH"
        && !DoesBattlerIgnoreAbilityChecks(G.ai.data.atkAbility, move)) {
        switch (atkPartnerAbility) {
          case "ABILITY_VOLT_ABSORB":
            if (!(G.ai.aiFlags & C.AI_FLAG_HP_AWARE)) return score - 10;
            break; // AI_HPAware handles it
          case "ABILITY_MOTOR_DRIVE":
            if (moveType === "Electric" && BattlerStatCanRise(battlerAtkPartner, atkPartnerAbility, STAT_SPEED))
              return score + 1;
            break;
          case "ABILITY_LIGHTNING_ROD":
            if (moveType === "Electric" && HasMoveWithSplit(battlerAtkPartner, "SPLIT_SPECIAL")
              && BattlerStatCanRise(battlerAtkPartner, atkPartnerAbility, STAT_SPATK))
              return score + 1;
            break;
          case "ABILITY_WATER_ABSORB":
          case "ABILITY_DRY_SKIN":
            if (!(G.ai.aiFlags & C.AI_FLAG_HP_AWARE)) return score - 10;
            break; // AI_HPAware handles it
          case "ABILITY_STORM_DRAIN":
            if (moveType === "Water" && HasMoveWithSplit(battlerAtkPartner, "SPLIT_SPECIAL")
              && BattlerStatCanRise(battlerAtkPartner, atkPartnerAbility, STAT_SPATK))
              return score + 1;
            break;
          case "ABILITY_WATER_COMPACTION":
            if (moveType === "Water" && GetMoveDamageResult(move) === C.MOVE_POWER_WEAK) return score + 1;
            return score - 10;
          case "ABILITY_FLASH_FIRE":
            if (moveType === "Fire" && HasMoveWithType(battlerAtkPartner, "Fire")
              && !(G.resourceFlags[battlerAtkPartner] & C.RESOURCE_FLAG_FLASH_FIRE)
              && atkPartnerHoldEffect !== "HOLD_EFFECT_MEGA_STONE")
              return score + 1;
            break;
          case "ABILITY_SAP_SIPPER":
            if (moveType === "Grass" && HasMoveWithSplit(battlerAtkPartner, "SPLIT_PHYSICAL")
              && BattlerStatCanRise(battlerAtkPartner, atkPartnerAbility, STAT_ATK))
              return score + 1;
            break;
          case "ABILITY_JUSTIFIED":
            if (moveType === "Dark" && !IS_MOVE_STATUS(move) && HasMoveWithSplit(battlerAtkPartner, "SPLIT_PHYSICAL")
              && BattlerStatCanRise(battlerAtkPartner, atkPartnerAbility, STAT_ATK)
              && !CanIndexMoveFaintTarget(battlerAtk, battlerAtkPartner, G.ai.movesetIndex, 1))
              return score + 1;
            break;
          case "ABILITY_RATTLED":
            if (!IS_MOVE_STATUS(move) && (moveType === "Dark" || moveType === "Ghost" || moveType === "Bug")
              && BattlerStatCanRise(battlerAtkPartner, atkPartnerAbility, STAT_SPEED)
              && !CanIndexMoveFaintTarget(battlerAtk, battlerAtkPartner, G.ai.movesetIndex, 1))
              return score + 1;
            break;
          case "ABILITY_CONTRARY":
            if (IsStatLoweringEffect(effect)) return score + 2;
            break;
          case "ABILITY_DEFIANT":
            if (IsStatLoweringEffect(effect) && BattlerStatCanRise(battlerAtkPartner, atkPartnerAbility, STAT_ATK))
              return score + 1;
            break;
          case "ABILITY_COMPETITIVE":
            if (IsStatLoweringEffect(effect) && BattlerStatCanRise(battlerAtkPartner, atkPartnerAbility, STAT_SPATK))
              return score + 1;
            break;
        }
      }
    }

    // Effects aimed at the partner on purpose.
    if (!partnerProtecting) {
      switch (effect) {
        case "EFFECT_PURIFY":
          if (G.battleMons[battlerAtkPartner].status1 & C.STATUS1_ANY) return score + 1;
          break;
        case "EFFECT_SWAGGER":
          // Quirk: AI_CanBeConfused gets TRUE (1, i.e. ABILITY_STENCH) as the ability.
          if (G.battleMons[battlerAtkPartner].statStages[STAT_ATK] < MAX_STAT_STAGE
            && HasMoveWithSplit(battlerAtkPartner, "SPLIT_PHYSICAL")
            && (!AI_CanBeConfused(battlerAtkPartner, "ABILITY_STENCH")
              || atkPartnerHoldEffect === "HOLD_EFFECT_CURE_CONFUSION"
              || atkPartnerHoldEffect === "HOLD_EFFECT_CURE_STATUS"))
            return score + 1;
          break;
        case "EFFECT_FLATTER":
          // Quirk: same TRUE-as-ability argument as Swagger.
          if (G.battleMons[battlerAtkPartner].statStages[STAT_SPATK] < MAX_STAT_STAGE
            && HasMoveWithSplit(battlerAtkPartner, "SPLIT_SPECIAL")
            && (!AI_CanBeConfused(battlerAtkPartner, "ABILITY_STENCH")
              || atkPartnerHoldEffect === "HOLD_EFFECT_CURE_CONFUSION"
              || atkPartnerHoldEffect === "HOLD_EFFECT_CURE_STATUS"))
            return score + 1;
          break;
        case "EFFECT_BEAT_UP":
          if (atkPartnerAbility === "ABILITY_JUSTIFIED" && moveType === "Dark" && !IS_MOVE_STATUS(move)
            && HasMoveWithSplit(battlerAtkPartner, "SPLIT_PHYSICAL")
            && BattlerStatCanRise(battlerAtkPartner, atkPartnerAbility, STAT_ATK)
            && !CanIndexMoveFaintTarget(battlerAtk, battlerAtkPartner, G.ai.movesetIndex, 0))
            return score + 1;
          break;
        case "EFFECT_SKILL_SWAP":
          if (G.ai.data.atkAbility !== G.ai.data.atkPartnerAbility && !attackerHasBadAbility) {
            if (G.ai.data.atkPartnerAbility === "ABILITY_TRUANT") return score + 10;
            else if (G.ai.data.atkAbility === "ABILITY_COMPOUND_EYES"
              && HasMoveWithLowAccuracy(battlerAtkPartner, FOE(battlerAtkPartner), 90, true, atkPartnerAbility,
                AI_GetAbility(FOE(battlerAtkPartner)), atkPartnerHoldEffect, AI_GetHoldEffect(FOE(battlerAtkPartner))))
              return score + 3;
          }
          break;
        case "EFFECT_ROLE_PLAY":
          if (attackerHasBadAbility && !partnerHasBadAbility) return score + 1;
          break;
        case "EFFECT_WORRY_SEED":
        case "EFFECT_GASTRO_ACID":
        case "EFFECT_SIMPLE_BEAM":
          if (partnerHasBadAbility) return score + 2;
          break;
        case "EFFECT_ENTRAINMENT":
          if (partnerHasBadAbility && IsAbilityOfRating(G.ai.data.atkAbility, 0)) return score + 1;
          break;
        case "EFFECT_SOAK": {
          // Quirk: `||` instead of `&&`, so this is true unless all three type slots are Water.
          const p = G.battleMons[battlerAtkPartner];
          if (atkPartnerAbility === "ABILITY_WONDER_GUARD"
            && (p.type1 !== "Water" || p.type2 !== "Water" || p.type3 !== "Water"))
            return score + 1;
          break;
        }
        case "EFFECT_INSTRUCT": {
          const instructedMove = GetWhoStrikesFirst(battlerAtk, battlerAtkPartner, true) === 0
            ? partnerMove : G.lastMoves[battlerAtkPartner];
          if (instructedMove !== "MOVE_NONE" && !IS_MOVE_STATUS(instructedMove)
            && targetBits(instructedMove) & MULTI_TARGET())
            return score + 1;
          break;
        }
        case "EFFECT_AFTER_YOU":
          if (GetWhoStrikesFirst(battlerAtkPartner, FOE(battlerAtkPartner), true) === 1
            || GetWhoStrikesFirst(battlerAtkPartner, BATTLE_PARTNER(FOE(battlerAtkPartner)), true) === 1) {
            const pe = gBattleMoves(partnerMove).effect;
            if (pe === "EFFECT_COUNTER" || pe === "EFFECT_MIRROR_COAT") break; // these want to go last
            return score + 1;
          }
          break;
      }
    }

    score -= 30; // otherwise don't hit the partner
  } else {
    switch (effect) {
      case "EFFECT_SKILL_SWAP":
        if (G.ai.data.atkAbility === "ABILITY_TRUANT") score += 5;
        else if (IsAbilityOfRating(G.ai.data.atkAbility, 0) || IsAbilityOfRating(G.ai.data.defAbility, 10)) score += 2;
        break;
      case "EFFECT_EARTHQUAKE":
      case "EFFECT_MAGNITUDE":
        if (!IsBattlerGrounded(battlerAtkPartner)
          || (GetWhoStrikesFirst(battlerAtk, battlerAtkPartner, true) === 1
            && IsUngroundingEffect(gBattleMoves(partnerMove).effect)))
          score += 2;
        else if (IS_BATTLER_OF_TYPE(battlerAtkPartner, "Fire") || IS_BATTLER_OF_TYPE(battlerAtkPartner, "Electric")
          || IS_BATTLER_OF_TYPE(battlerAtkPartner, "Poison") || IS_BATTLER_OF_TYPE(battlerAtkPartner, "Rock"))
          score -= 10;
        else score -= 3;
        break;
    }
  }
  return score;
}

const FIRST_TURN_EFFECTS = new Set([
  "EFFECT_ATTACK_UP", "EFFECT_DEFENSE_UP", "EFFECT_SPEED_UP", "EFFECT_SPECIAL_ATTACK_UP", "EFFECT_SPECIAL_DEFENSE_UP",
  "EFFECT_ACCURACY_UP", "EFFECT_EVASION_UP", "EFFECT_ATTACK_DOWN", "EFFECT_DEFENSE_DOWN", "EFFECT_SPEED_DOWN",
  "EFFECT_SPECIAL_ATTACK_DOWN", "EFFECT_SPECIAL_DEFENSE_DOWN", "EFFECT_ACCURACY_DOWN", "EFFECT_EVASION_DOWN",
  "EFFECT_CONVERSION", "EFFECT_LIGHT_SCREEN", "EFFECT_FOCUS_ENERGY", "EFFECT_CONFUSE", "EFFECT_ATTACK_UP_2",
  "EFFECT_DEFENSE_UP_2", "EFFECT_DEFENSE_UP_3", "EFFECT_SPEED_UP_2", "EFFECT_SPECIAL_ATTACK_UP_2",
  "EFFECT_SPECIAL_ATTACK_UP_3", "EFFECT_SPECIAL_DEFENSE_UP_2", "EFFECT_ACCURACY_UP_2", "EFFECT_EVASION_UP_2",
  "EFFECT_ATTACK_DOWN_2", "EFFECT_DEFENSE_DOWN_2", "EFFECT_SPEED_DOWN_2", "EFFECT_SPECIAL_ATTACK_DOWN_2",
  "EFFECT_SPECIAL_DEFENSE_DOWN_2", "EFFECT_ACCURACY_DOWN_2", "EFFECT_EVASION_DOWN_2", "EFFECT_REFLECT",
  "EFFECT_POISON", "EFFECT_PARALYZE", "EFFECT_SUBSTITUTE", "EFFECT_LEECH_SEED", "EFFECT_MINIMIZE", "EFFECT_CURSE",
  "EFFECT_SWAGGER", "EFFECT_CAMOUFLAGE", "EFFECT_YAWN", "EFFECT_DEFENSE_CURL", "EFFECT_TORMENT", "EFFECT_FLATTER",
  "EFFECT_WILL_O_WISP", "EFFECT_INGRAIN", "EFFECT_IMPRISON", "EFFECT_TEETER_DANCE", "EFFECT_TICKLE",
  "EFFECT_COSMIC_POWER", "EFFECT_BULK_UP", "EFFECT_CALM_MIND", "EFFECT_ACUPRESSURE", "EFFECT_AUTOTOMIZE",
  "EFFECT_SHIFT_GEAR", "EFFECT_SHELL_SMASH", "EFFECT_GROWTH", "EFFECT_QUIVER_DANCE", "EFFECT_ATTACK_SPATK_UP",
  "EFFECT_ATTACK_ACCURACY_UP", "EFFECT_PSYCHIC_TERRAIN", "EFFECT_GRASSY_TERRAIN", "EFFECT_ELECTRIC_TERRAIN",
  "EFFECT_MISTY_TERRAIN", "EFFECT_STEALTH_ROCK", "EFFECT_TOXIC_SPIKES", "EFFECT_TRICK_ROOM", "EFFECT_WONDER_ROOM",
  "EFFECT_MAGIC_ROOM", "EFFECT_TAILWIND", "EFFECT_DRAGON_DANCE", "EFFECT_STICKY_WEB", "EFFECT_RAIN_DANCE",
  "EFFECT_SUNNY_DAY", "EFFECT_SANDSTORM", "EFFECT_HAIL", "EFFECT_GEOMANCY",
]);

/** AI_FLAG_SETUP_FIRST_TURN: set-up and status effects get +2 on the battle's first turn. */
export function AI_SetupFirstTurn(battlerAtk: number, battlerDef: number, move: string, score: number): number {
  if (IsTargetingPartner(battlerAtk, battlerDef) || G.battleTurnCounter !== 0) return score;

  // Inclement: with smart switching, don't set up when the foe is faster and can KO us.
  if (G.ai.aiFlags & C.AI_FLAG_SMART_SWITCHING
    && GetWhoStrikesFirst(battlerAtk, battlerDef, true) === 1
    && CanTargetFaintAi(battlerDef, battlerAtk)
    && GetMovePriority(battlerAtk, move) === 0)
    return score - 20;

  if (FIRST_TURN_EFFECTS.has(gBattleMoves(move).effect)) score += 2;
  return score;
}

const RISKY_EFFECTS = new Set([
  "EFFECT_SLEEP", "EFFECT_EXPLOSION", "EFFECT_MIRROR_MOVE", "EFFECT_OHKO", "EFFECT_CONFUSE", "EFFECT_METRONOME",
  "EFFECT_PSYWAVE", "EFFECT_COUNTER", "EFFECT_DESTINY_BOND", "EFFECT_SWAGGER", "EFFECT_ATTRACT", "EFFECT_PRESENT",
  "EFFECT_ALL_STATS_UP_HIT", "EFFECT_BELLY_DRUM", "EFFECT_MIRROR_COAT", "EFFECT_FOCUS_PUNCH", "EFFECT_REVENGE",
  "EFFECT_TEETER_DANCE",
]);

/** AI_FLAG_RISKY: high-crit moves +2; gambling effects +2 on a coin flip. */
export function AI_Risky(battlerAtk: number, battlerDef: number, move: string, score: number): number {
  if (IsTargetingPartner(battlerAtk, battlerDef)) return score;
  if (moveHasFlag(move, "FLAG_HIGH_CRIT")) score += 2;
  if (RISKY_EFFECTS.has(gBattleMoves(move).effect)) {
    if (G.rng.below(2, 1)) score += 2; // Random() & 1
  }
  return score;
}

/** AI_FLAG_PREFER_STRONGEST_MOVE */
export function AI_PreferStrongestMove(battlerAtk: number, battlerDef: number, move: string, score: number): number {
  if (IsTargetingPartner(battlerAtk, battlerDef)) return score;
  if (GetMoveDamageResult(move) === C.MOVE_POWER_BEST) score += 1;
  return score;
}

/** AI_FLAG_PREFER_BATON_PASS */
export function AI_PreferBatonPass(battlerAtk: number, battlerDef: number, move: string, score: number): number {
  if (IsTargetingPartner(battlerAtk, battlerDef)
    || CountUsablePartyMons(battlerAtk) === 0
    || GetMoveDamageResult(move) !== C.MOVE_POWER_WEAK
    || !HasMoveEffect(battlerAtk, "EFFECT_BATON_PASS")
    || IsBattlerTrapped(battlerAtk, true))
    return score;

  const effect = gBattleMoves(move).effect;
  if (IsStatRaisingEffect(effect)) {
    if (G.battleTurnCounter === 0) score += 5;
    else if (GetHealthPercentage(battlerAtk) < 60) score -= 10;
    else score++;
  }

  switch (effect) {
    case "EFFECT_INGRAIN":
      if (!(G.statuses3[battlerAtk] & C.STATUS3_ROOTED)) score += 2;
      break;
    case "EFFECT_AQUA_RING":
      if (!(G.statuses3[battlerAtk] & C.STATUS3_AQUA_RING)) score += 2;
      break;
    case "EFFECT_PROTECT":
      if (G.lastMoves[battlerAtk] === "MOVE_PROTECT" || G.lastMoves[battlerAtk] === "MOVE_DETECT") score -= 2;
      else score += 2;
      break;
    case "EFFECT_BATON_PASS":
      for (let i = STAT_ATK; i < NUM_BATTLE_STATS; i++) score = IncreaseStatUpScore(battlerAtk, battlerDef, i, score);
      if (G.statuses3[battlerAtk] & (C.STATUS3_ROOTED | C.STATUS3_AQUA_RING)) score += 2;
      if (G.statuses3[battlerAtk] & C.STATUS3_LEECHSEED) score -= 3;
      break;
  }
  return score;
}

const HIGH_HP_BAD = new Set([
  "EFFECT_EXPLOSION", "EFFECT_RESTORE_HP", "EFFECT_REST", "EFFECT_DESTINY_BOND", "EFFECT_FLAIL", "EFFECT_ENDURE",
  "EFFECT_MORNING_SUN", "EFFECT_SYNTHESIS", "EFFECT_MOONLIGHT", "EFFECT_SHORE_UP", "EFFECT_SOFTBOILED", "EFFECT_ROOST",
  "EFFECT_MEMENTO", "EFFECT_GRUDGE",
]);
const MED_HP_BAD = new Set([
  "EFFECT_EXPLOSION", "EFFECT_BIDE", "EFFECT_CONVERSION", "EFFECT_LIGHT_SCREEN", "EFFECT_MIST", "EFFECT_FOCUS_ENERGY",
  "EFFECT_CONVERSION_2", "EFFECT_SAFEGUARD", "EFFECT_BELLY_DRUM",
]);
const LOW_HP_BAD = new Set([
  "EFFECT_BIDE", "EFFECT_CONVERSION", "EFFECT_REFLECT", "EFFECT_LIGHT_SCREEN", "EFFECT_AURORA_VEIL", "EFFECT_MIST",
  "EFFECT_FOCUS_ENERGY", "EFFECT_RAGE", "EFFECT_CONVERSION_2", "EFFECT_LOCK_ON", "EFFECT_SAFEGUARD",
  "EFFECT_BELLY_DRUM", "EFFECT_PSYCH_UP", "EFFECT_MIRROR_COAT", "EFFECT_SOLARBEAM", "EFFECT_TWO_TURNS_ATTACK",
  "EFFECT_ERUPTION", "EFFECT_TICKLE", "EFFECT_SUNNY_DAY", "EFFECT_SANDSTORM", "EFFECT_HAIL", "EFFECT_RAIN_DANCE",
]);
const TARGET_MED_HP_BAD = new Set([
  "EFFECT_ATTACK_UP", "EFFECT_DEFENSE_UP", "EFFECT_SPEED_UP", "EFFECT_SPECIAL_ATTACK_UP", "EFFECT_SPECIAL_DEFENSE_UP",
  "EFFECT_ACCURACY_UP", "EFFECT_EVASION_UP", "EFFECT_ATTACK_DOWN", "EFFECT_DEFENSE_DOWN", "EFFECT_SPEED_DOWN",
  "EFFECT_SPECIAL_ATTACK_DOWN", "EFFECT_SPECIAL_DEFENSE_DOWN", "EFFECT_ACCURACY_DOWN", "EFFECT_EVASION_DOWN",
  "EFFECT_MIST", "EFFECT_FOCUS_ENERGY", "EFFECT_ATTACK_UP_2", "EFFECT_DEFENSE_UP_2", "EFFECT_SPEED_UP_2",
  "EFFECT_SPECIAL_ATTACK_UP_2", "EFFECT_SPECIAL_DEFENSE_UP_2", "EFFECT_ACCURACY_UP_2", "EFFECT_EVASION_UP_2",
  "EFFECT_ATTACK_DOWN_2", "EFFECT_DEFENSE_DOWN_2", "EFFECT_SPEED_DOWN_2", "EFFECT_SPECIAL_ATTACK_DOWN_2",
  "EFFECT_SPECIAL_DEFENSE_DOWN_2", "EFFECT_ACCURACY_DOWN_2", "EFFECT_EVASION_DOWN_2", "EFFECT_POISON",
  "EFFECT_PAIN_SPLIT", "EFFECT_PERISH_SONG", "EFFECT_SAFEGUARD", "EFFECT_TICKLE", "EFFECT_COSMIC_POWER",
  "EFFECT_BULK_UP", "EFFECT_CALM_MIND", "EFFECT_DRAGON_DANCE", "EFFECT_DEFENSE_UP_3", "EFFECT_SPECIAL_ATTACK_UP_3",
]);

/** AI_FLAG_HP_AWARE: adjusts by the user's and the target's HP. */
export function AI_HPAware(battlerAtk: number, battlerDef: number, move: string, score: number): number {
  const effect = gBattleMoves(move).effect;

  SetTypeBeforeUsingMove(move, battlerAtk);
  const moveType = GET_MOVE_TYPE(move);

  if (IsTargetingPartner(battlerAtk, battlerDef)) {
    // Healing the partner, or feeding its absorb ability.
    const pa = G.ai.data.atkPartnerAbility;
    if ((effect === "EFFECT_HEAL_PULSE" || effect === "EFFECT_HIT_ENEMY_HEAL_ALLY")
      || (moveType === "Electric" && pa === "ABILITY_VOLT_ABSORB")
      || (moveType === "Water" && (pa === "ABILITY_DRY_SKIN" || pa === "ABILITY_WATER_ABSORB"))) {
      if (CanTargetFaintAi(FOE(battlerAtk), G.ai.data.battlerAtkPartner)
        || CanTargetFaintAi(BATTLE_PARTNER(FOE(battlerAtk)), G.ai.data.battlerAtkPartner))
        score--;
      if (GetHealthPercentage(battlerDef) <= 50) score++;
    }
  } else {
    // Our own HP.
    if (GetHealthPercentage(battlerAtk) > 70) {
      if (HIGH_HP_BAD.has(effect)) score -= 2;
    } else if (GetHealthPercentage(battlerAtk) > 30) {
      if (IsStatRaisingEffect(effect) || IsStatLoweringEffect(effect)) score -= 2;
      if (MED_HP_BAD.has(effect)) score -= 2;
    } else {
      if (IsStatRaisingEffect(effect) || IsStatLoweringEffect(effect)) score -= 2;
      if (LOW_HP_BAD.has(effect)) score -= 2;
    }
  }

  // The target's HP.
  if (CanIndexMoveFaintTarget(battlerAtk, battlerDef, G.ai.movesetIndex, 0)) {
    score += 2;
  } else if (GetHealthPercentage(battlerDef) > 70) {
    // nothing
  } else if (GetHealthPercentage(battlerDef) > 30) {
    if (TARGET_MED_HP_BAD.has(effect)) score -= 2;
  } else {
    if (IS_MOVE_STATUS(move)) score -= 2;
  }
  return score;
}
