// Inclement Emerald's damage formula, ported from its source (battle_util.c @ 93e9673):
// CalculateMoveDamage, CalcMoveBasePower, CalcMoveBasePowerAfterModifiers, CalcAttackStat,
// CalcDefenseStat, CalcFinalDmg, CalcTypeEffectivenessMultiplier, plus SetTypeBeforeUsingMove
// (battle_main.c). Our own code: the rules are the game's, the code is not copied.
//
// Fixed-damage, one-hit-KO, counter and Beat Up moves, crit chance and multi-hit counts come from
// battle_script_commands.c and battle_ai_util.c (AI_CalcDamage).
// Doubles: partner abilities (Battery, Power Spot, Steely Spirit, Plus/Minus, Flower Gift, Friend Guard) apply
// when the battle gives the allies; spread moves get 0.75x.

import { items, meta, moves, species as allSpecies, typeChartFor, type Move } from "../data/inclement.ts";
import type { Battle, Battler, MoveContext } from "./battle.ts";
import { applyModifier, div, mulModifier, percentToModifier, uq } from "./fixed.ts";
import { STAT_STAGE_RATIOS } from "./stats.ts";

const TYPES = meta.types as string[];
const typeId = (name: string) => TYPES.indexOf(name);

// ---------- Ability lookups (GetBattlerAbility) ----------

/** sAbilitiesAffectedByMoldBreaker */
const MOLD_BREAKABLE = new Set(
  [
    "BATTLE_ARMOR", "CLEAR_BODY", "DAMP", "DRY_SKIN", "FILTER", "FLASH_FIRE", "FLOWER_GIFT", "HEATPROOF",
    "HYPER_CUTTER", "IMMUNITY", "INNER_FOCUS", "INSOMNIA", "KEEN_EYE", "LEAF_GUARD", "LEVITATE", "LIGHTNING_ROD",
    "LIMBER", "MAGMA_ARMOR", "MARVEL_SCALE", "MOTOR_DRIVE", "OBLIVIOUS", "OWN_TEMPO", "SAND_VEIL", "SHELL_ARMOR",
    "SHIELD_DUST", "SIMPLE", "SNOW_CLOAK", "SOLID_ROCK", "SOUNDPROOF", "STICKY_HOLD", "STORM_DRAIN", "STURDY",
    "SUCTION_CUPS", "TANGLED_FEET", "THICK_FAT", "UNAWARE", "VITAL_SPIRIT", "VOLT_ABSORB", "WATER_ABSORB",
    "WATER_VEIL", "WHITE_SMOKE", "WONDER_GUARD", "BIG_PECKS", "CONTRARY", "FRIEND_GUARD", "HEAVY_METAL",
    "LIGHT_METAL", "MAGIC_BOUNCE", "MULTISCALE", "SAP_SIPPER", "TELEPATHY", "WONDER_SKIN", "AROMA_VEIL",
    "BULLETPROOF", "FLOWER_VEIL", "FUR_COAT", "OVERCOAT", "SWEET_VEIL", "DAZZLING", "DISGUISE", "FLUFFY",
    "QUEENLY_MAJESTY", "WATER_BUBBLE", "MIRROR_ARMOR", "PUNK_ROCK", "ICE_SCALES", "ICE_FACE", "PASTEL_VEIL",
  ].map((a) => "ABILITY_" + a),
);
const MOLD_BREAKERS = new Set(["ABILITY_MOLD_BREAKER", "ABILITY_TERAVOLT", "ABILITY_TURBOBLAZE"]);

export interface DamageResult {
  /** The 16 possible damage values, lowest roll (85%) first. Empty when the move does no damage. */
  rolls: number[];
  moveType: string;
  /** Type effectiveness as a multiplier (0, 0.25, 0.5, 1, 2, 4...). */
  effectiveness: number;
  /** Base power after modifiers (gBattleMovePower). */
  basePower: number;
  attack: number;
  defense: number;
  isCrit: boolean;
  /** Why there is no damage, or why the result is not computed. */
  note?: string;
  /** Chance of a critical hit (CalcCritChanceStage, Gen 7 odds), 0..1. */
  critChance: number;
  /** Multi-hit moves: number of hits and their chances. Rolls are for one hit. */
  hits?: { count: number; chance: number }[];
  /** One-hit KO moves: chance to hit (Cmd_tryKO). */
  hitChance?: number;
  /** Fixed damage: no random roll, no crit (rolls may hold Psywave's 101 values). */
  fixed?: boolean;
  /** Triple Kick / Triple Axel: hits counted (rolls are their total), each hit's power and damage range, and the
   * chance of exactly 1, 2 or 3 hits once the first lands (each later hit checks accuracy; base accuracy only). */
  tripleKick?: { count: number; powers: number[]; perHit: [number, number][]; odds: number[]; sure: boolean };
  /** At full HP the target survives a KO hit at 1 HP (Cmd_adjustdamage). */
  hangsOn?: "Focus Sash" | "Sturdy";
  /** Focus Band: % chance to survive a KO hit at 1 HP. */
  focusBand?: number;
  /** Mimikyu's Disguise takes this hit (no damage), then breaks. */
  disguise?: boolean;
}

/** sCriticalHitChance (B_CRIT_CHANCE = GEN_7): 1 in N per stage. */
const HOLD_EFFECT_BY_NUMBER: Record<number, string> = {
  107: "HOLD_EFFECT_PLATE",
  120: "HOLD_EFFECT_DRIVE",
  158: "HOLD_EFFECT_MEMORY",
};

const CRIT_ODDS = [24, 8, 2, 1, 1];

/** IsNeutralizingGasBannedAbility */
const NEUTRALIZING_GAS_IMMUNE = new Set(
  ["MULTITYPE", "ZEN_MODE", "STANCE_CHANGE", "POWER_CONSTRUCT", "SCHOOLING", "RKS_SYSTEM", "SHIELDS_DOWN",
   "COMATOSE", "DISGUISE", "GULP_MISSILE", "ICE_FACE", "AS_ONE_ICE_RIDER", "AS_ONE_SHADOW_RIDER"].map((a) => "ABILITY_" + a),
);

/** Cmd_setmultihitcounter with B_MULTI_HIT_CHANCE = GEN_7. The comment there says 1/3, 1/3, 1/6, 1/6, but the code
 * rolls Random() % 4 and only re-rolls on 3: 2 hits 1/6, 3 hits 1/3, 4 hits 1/4, 5 hits 1/4. */
const MULTI_HIT_ODDS = [
  { count: 2, chance: 1 / 6 },
  { count: 3, chance: 1 / 3 },
  { count: 4, chance: 1 / 4 },
  { count: 5, chance: 1 / 4 },
];

const STATUS_ANY = new Set(["brn", "par", "psn", "tox", "slp", "frz"]);

export function calculateDamage(battle: Battle, moveId: string, ctx: MoveContext = {}): DamageResult {
  const { field, attacker: atk, defender: def, attackerSide, defenderSide } = battle;
  const move: Move = moves[moveId];
  const isCrit = !!ctx.isCrit;
  const flags = new Set(move.flags);
  const effect = move.effect;
  const empty = (extra: Partial<DamageResult>): DamageResult => ({
    rolls: [], moveType: move.type, effectiveness: 1, basePower: 0, attack: 0, defense: 0, isCrit, critChance: 0, ...extra,
  });

  if (move.category === "Status" || (move.power === 0 && !POWER_FROM_EFFECT.has(effect))) {
    return empty({ note: "Status move: no damage." });
  }

  // Beat Up (B_BEAT_UP_DMG = GEN_8): one hit per party member that can attack, each with power
  // baseAttack / 10 + 5 of that member (CalcBeatUpPower), all using the user's own stats.
  if (effect === "EFFECT_BEAT_UP" && ctx.beatUpPower === undefined && !ctx.formulaOnly) {
    const party = ctx.beatUpParty?.length ? ctx.beatUpParty : [atk.species];
    const each = party.map((sp) =>
      calculateDamage(battle, moveId, { ...ctx, beatUpPower: div(allSpecies[sp].baseStats.atk, 10) + 5 }),
    );
    const first = each[0];
    if (!first.rolls.length) return first;
    return {
      ...first,
      rolls: first.rolls.map((_, i) => each.reduce((t, r) => t + r.rolls[i], 0)),
      basePower: each.reduce((t, r) => t + r.basePower, 0),
      note: `${party.length} hit${party.length > 1 ? "s" : ""} (powers ${each.map((r) => r.basePower).join(", ")}); totals add the same roll for every hit.`,
    };
  }

  // Triple Kick / Triple Axel in Inclement: up to 3 hits (CANCELLER_MULTIHIT_MOVES). Each hit runs the script again and
  // adds 20 to sTRIPLE_KICK_POWER before hitting; the counter is only cleared once per move (CANCELLER_FLAGS), so the
  // hits have power 20+20, 20+40, 20+60. Every hit after the first checks accuracy again unless the user has Skill Link
  // (Cmd_accuracycheck), and a miss ends the move.
  if (effect === "EFFECT_TRIPLE_KICK" && ctx.tripleKickPower === undefined && !ctx.formulaOnly) {
    const n = ctx.hitCount && ctx.hitCount >= 1 && ctx.hitCount <= 3 ? ctx.hitCount : 3;
    const each = [1, 2, 3].slice(0, n).map((k) => calculateDamage(battle, moveId, { ...ctx, tripleKickPower: 20 * k }));
    const first = each[0];
    if (!first.rolls.length) return first;
    const sure = (atk.ability === "ABILITY_SKILL_LINK" && !atk.gastroAcid)
      || atk.ability === "ABILITY_NO_GUARD" || def.ability === "ABILITY_NO_GUARD";
    const a = sure ? 1 : (move.accuracy || 100) / 100;
    return {
      ...first,
      rolls: first.rolls.map((_, i) => each.reduce((t, r) => t + r.rolls[i], 0)),
      basePower: each[n - 1].basePower,
      // Sturdy / Focus Sash only hold for one hit: the next hit gets through.
      ...(n > 1 ? { hangsOn: undefined } : {}),
      tripleKick: {
        count: n,
        powers: each.map((r) => r.basePower),
        perHit: each.map((r) => [r.rolls[0], r.rolls[r.rolls.length - 1]] as [number, number]),
        // Once the first hit lands: exactly 1, 2 or 3 hits.
        odds: [1 - a, a * (1 - a), a * a],
        sure,
      },
      note: undefined,
    };
  }

  // --- Ability and item lookups ---
  const moldBreaking =
    (MOLD_BREAKERS.has(atk.ability) && !atk.gastroAcid) || flags.has("FLAG_TARGET_ABILITY_IGNORED");
  const atkAlly = field.doubles && battle.attackerAlly && battle.attackerAlly.hp > 0 ? battle.attackerAlly : undefined;
  const defAlly = field.doubles && battle.defenderAlly && battle.defenderAlly.hp > 0 ? battle.defenderAlly : undefined;
  const neutralizingGas = [atk, def, atkAlly, defAlly].some(
    (b) => b && b.ability === "ABILITY_NEUTRALIZING_GAS" && !b.gastroAcid,
  );
  const ability = (b: Battler): string => {
    if (b.gastroAcid) return "ABILITY_NONE";
    if (neutralizingGas && !NEUTRALIZING_GAS_IMMUNE.has(b.ability)) return "ABILITY_NONE";
    if (moldBreaking && MOLD_BREAKABLE.has(b.ability)) return "ABILITY_NONE";
    return b.ability;
  };
  const onField = (a: string) => ability(atk) === a || ability(def) === a;
  const weatherHasEffect = !onField("ABILITY_CLOUD_NINE") && !onField("ABILITY_AIR_LOCK");
  const holdEffect = (b: Battler, checkNegating = true): string => {
    if (checkNegating && (b.embargo || field.magicRoom || ability(b) === "ABILITY_KLUTZ")) return "HOLD_EFFECT_NONE";
    return (b.item && items[b.item]?.holdEffect) || "HOLD_EFFECT_NONE";
  };
  const holdParam = (b: Battler) => (b.item && items[b.item]?.holdEffectParam) || 0;

  // gBattleWeather bits
  const w = field.weather;
  const src = field.weatherSource;
  const weather = {
    rainTemporary: w === "rain" && src === "move",
    rainPermanent: w === "rain" && src === "ability",
    rainPrimal: w === "rain" && src === "primal",
    sunTemporary: w === "sun" && src === "move",
    sunPermanent: w === "sun" && src === "ability",
    sunPrimal: w === "sun" && src === "primal",
    rainAny: w === "rain",
    sunAny: w === "sun",
    sandAny: w === "sand",
    hailAny: w === "hail",
    strongWinds: w === "strongWinds",
  };
  type WeatherFlag = keyof typeof weather;
  /** IsBattlerWeatherAffected */
  const weatherAffects = (b: Battler, ...which: WeatherFlag[]) => {
    if (!weatherHasEffect) return false;
    if (!which.some((f) => weather[f])) return false;
    if ((weather.sunAny || weather.rainAny) && holdEffect(b) === "HOLD_EFFECT_UTILITY_UMBRELLA") return false;
    return true;
  };
  /** WEATHER_HAS_EFFECT && gBattleWeather & flags (no umbrella check) */
  const weatherIs = (...which: WeatherFlag[]) => weatherHasEffect && which.some((f) => weather[f]);

  const typesOf = (b: Battler): [string, string, string] => {
    const t = b.types ?? allSpecies[b.species].types;
    return [t[0], t[1] ?? t[0], b.type3 ?? "Mystery"];
  };
  const isOfType = (b: Battler, type: string) => typesOf(b).includes(type);
  const isGrounded = (b: Battler): boolean => {
    if (holdEffect(b) === "HOLD_EFFECT_IRON_BALL") return true;
    if (field.gravity || b.rooted || b.smackedDown) return true;
    if (b.telekinesis || b.magnetRise) return false;
    if (holdEffect(b) === "HOLD_EFFECT_AIR_BALLOON") return false;
    if (ability(b) === "ABILITY_LEVITATE") return false;
    if (isOfType(b, "Flying")) return false;
    return true;
  };
  const stage = (b: Battler, s: "atk" | "def" | "spa" | "spd" | "spe") => (b.stages?.[s] ?? 0) + 6;
  const baseSpeciesOf = (id: string) => allSpecies[id]?.baseSpecies ?? id;
  const isSemiInvulnerable = (b: Battler) => !!(b.underground || b.underwater || b.onAir);

  // GetBattleMoveSplit: gSwapDamageCategory makes the move physical (VARIOUS_PHOTON_GEYSER_CHECK and
  // VARIOUS_SHELL_SIDE_ARM_CHECK, which compare raw stats with stat stages only).
  const staged = (b: Battler, s: "atk" | "def" | "spa" | "spd") =>
    div(b.stats[s] * STAT_STAGE_RATIOS[stage(b, s)][0], STAT_STAGE_RATIOS[stage(b, s)][1]);
  let swapCategory = false;
  let categoryNote: string | undefined;
  if (effect === "EFFECT_PHOTON_GEYSER") {
    swapCategory = staged(atk, "atk") > staged(atk, "spa");
  } else if (effect === "EFFECT_SHELL_SIDE_ARM") {
    const lvl = div(2 * atk.level, 5) + 2;
    const physical = div(div(lvl * move.power * staged(atk, "atk"), Math.max(1, staged(def, "def"))), 50);
    const special = div(div(lvl * move.power * staged(atk, "spa"), Math.max(1, staged(def, "spd"))), 50);
    swapCategory = physical > special;
    if (physical === special) categoryNote = "Tie: 50% chance to be physical (shown as special).";
  }
  if (swapCategory && effect === "EFFECT_SHELL_SIDE_ARM") flags.add("FLAG_MAKES_CONTACT"); // IsMoveMakingContact
  const isPhysical = swapCategory || move.category === "Physical";
  const isSpecial = !swapCategory && move.category === "Special";

  // --- SetTypeBeforeUsingMove (battle_main.c) ---
  const hold = holdEffect(atk);
  let dynamicType: string | null = null;
  let ateBoost = false;
  if (effect === "EFFECT_WEATHER_BALL") {
    if (weatherHasEffect) {
      if (weather.rainAny && hold !== "HOLD_EFFECT_UTILITY_UMBRELLA") dynamicType = "Water";
      else if (weather.sandAny) dynamicType = "Rock";
      else if (weather.sunAny && hold !== "HOLD_EFFECT_UTILITY_UMBRELLA") dynamicType = "Fire";
      else if (weather.hailAny) dynamicType = "Ice";
      else dynamicType = "Normal";
    }
  } else if (effect === "EFFECT_HIDDEN_POWER") {
    const iv = atk.ivs ?? { hp: 31, atk: 31, def: 31, spe: 31, spa: 31, spd: 31 };
    const bits =
      (iv.hp & 1) | ((iv.atk & 1) << 1) | ((iv.def & 1) << 2) | ((iv.spe & 1) << 3) | ((iv.spa & 1) << 4) | ((iv.spd & 1) << 5);
    let t = div(15 * bits, 63) + 1;
    if (t >= typeId("Mystery")) t++;
    dynamicType = TYPES[t];
  } else if (effect === "EFFECT_CHANGE_TYPE_ON_ITEM") {
    // The move's argument is the hold effect's number (HOLD_EFFECT_PLATE 107, _DRIVE 120, _MEMORY 158).
    if (atk.item && hold === HOLD_EFFECT_BY_NUMBER[Number(move.argument)]) {
      const sid = items[atk.item]?.secondaryId;
      if (sid !== undefined) dynamicType = TYPES[sid];
    }
  } else if (effect === "EFFECT_REVELATION_DANCE") {
    const [t1, t2, t3] = typesOf(atk);
    dynamicType = t1 !== "Mystery" ? t1 : t2 !== "Mystery" ? t2 : t3 !== "Mystery" ? t3 : null;
  } else if (effect === "EFFECT_NATURAL_GIFT") {
    if (atk.item && items[atk.item]?.pocket === "POCKET_BERRIES") dynamicType = items[atk.item].naturalGift?.type ?? "Normal";
  } else if (effect === "EFFECT_TERRAIN_PULSE") {
    if (field.terrain !== "none" && isGrounded(atk)) {
      dynamicType = { electric: "Electric", grassy: "Grass", misty: "Fairy", psychic: "Psychic" }[field.terrain];
    }
  }
  const atkAbility = ability(atk);
  let moveType = dynamicType ?? move.type;
  const ateTypes: Record<string, string> = {
    ABILITY_PIXILATE: "Fairy",
    ABILITY_REFRIGERATE: "Ice",
    ABILITY_AERILATE: "Flying",
    ABILITY_GALVANIZE: "Electric",
  };
  const notTypeChanging = !["EFFECT_HIDDEN_POWER", "EFFECT_WEATHER_BALL"].includes(effect);
  if (field.ionDeluge && moveType === "Normal") {
    moveType = "Electric";
  } else if (
    move.type === "Normal" &&
    notTypeChanging &&
    !["EFFECT_CHANGE_TYPE_ON_ITEM", "EFFECT_NATURAL_GIFT"].includes(effect) &&
    ateTypes[atkAbility]
  ) {
    moveType = ateTypes[atkAbility];
    ateBoost = true;
  } else if (move.type !== "Normal" && notTypeChanging && atkAbility === "ABILITY_NORMALIZE") {
    moveType = "Normal";
    ateBoost = true;
  } else if (flags.has("FLAG_SOUND") && atkAbility === "ABILITY_LIQUID_VOICE") {
    moveType = "Water";
  } else if (flags.has("FLAG_SOUND") && atkAbility === "ABILITY_SAND_SONG") {
    moveType = "Ground";
  } else if (moveId === "MOVE_AURA_WHEEL" && atk.species === "SPECIES_MORPEKO_HANGRY") {
    moveType = "Dark";
  }
  const gemBoost =
    hold === "HOLD_EFFECT_GEMS" && !!atk.item && TYPES[items[atk.item]?.secondaryId ?? -1] === moveType;
  const gemParam = gemBoost ? holdParam(atk) : 0;

  // --- Abilities that block or absorb the move (ABILITYEFFECT_MOVES_BLOCK / ABSORBING) ---
  const defAbility = ability(def);
  const absorbs: Record<string, string> = {
    ABILITY_VOLT_ABSORB: "Electric",
    ABILITY_WATER_ABSORB: "Water",
    ABILITY_DRY_SKIN: "Water",
    ABILITY_MOTOR_DRIVE: "Electric",
    ABILITY_LIGHTNING_ROD: "Electric",
    ABILITY_STORM_DRAIN: "Water",
    ABILITY_SAP_SIPPER: "Grass",
    ABILITY_FLASH_FIRE: "Fire",
  };
  if (!ctx.formulaOnly && absorbs[defAbility] === moveType) return empty({ moveType, effectiveness: 0, note: "Absorbed by the target's ability." });
  if (
    !ctx.formulaOnly &&
    ((defAbility === "ABILITY_SOUNDPROOF" && flags.has("FLAG_SOUND")) ||
    (defAbility === "ABILITY_BULLETPROOF" && flags.has("FLAG_BALLISTIC")) ||
    ((defAbility === "ABILITY_DAZZLING" || defAbility === "ABILITY_QUEENLY_MAJESTY") && move.priority > 0))
  ) {
    return empty({ moveType, effectiveness: 0, note: "Blocked by the target's ability." });
  }

  // --- CalcTypeEffectivenessMultiplier ---
  const chart = typeChartFor(field.inverse);
  const mulByTypeEffectiveness = (modifier: number, type: string, defType: string): number => {
    let mod = uq(chart[type][defType]);
    if (mod === 0 && holdEffect(def) === "HOLD_EFFECT_RING_TARGET") mod = uq(1);
    else if ((type === "Fighting" || type === "Normal") && defType === "Ghost" && def.foresight && mod === 0) mod = uq(1);
    else if ((type === "Fighting" || type === "Normal") && defType === "Ghost" && atkAbility === "ABILITY_SCRAPPY" && mod === 0)
      mod = uq(1);
    if (type === "Psychic" && defType === "Dark" && def.miracleEye && mod === 0) mod = uq(1);
    if (effect === "EFFECT_FREEZE_DRY" && defType === "Water") mod = uq(2);
    if (type === "Ground" && defType === "Flying" && isGrounded(def) && mod === 0) mod = uq(1);
    if (type === "Fire" && def.tarShot) mod = uq(2);
    if (weatherIs("strongWinds") && defType === "Flying" && mod >= uq(2)) mod = uq(1);
    return mulModifier(modifier, mod);
  };
  const typeEffInternal = (type: string, modifier: number): number => {
    const [t1, t2, t3] = typesOf(def);
    modifier = mulByTypeEffectiveness(modifier, type, t1);
    if (t2 !== t1) modifier = mulByTypeEffectiveness(modifier, type, t2);
    if (t3 !== "Mystery" && t3 !== t2 && t3 !== t1) modifier = mulByTypeEffectiveness(modifier, type, t3);
    const ungroundedOk = flags.has("FLAG_DMG_UNGROUNDED_IGNORE_TYPE_IF_FLYING");
    if (type === "Ground" && !isGrounded(def) && !ungroundedOk) modifier = 0;
    if (!isGrounded(def) && ungroundedOk && isOfType(def, "Flying")) modifier = uq(1);
    if (defAbility === "ABILITY_WONDER_GUARD" && modifier <= uq(1) && move.power) modifier = 0;
    return modifier;
  };
  let typeEff = uq(1);
  if (moveId !== "MOVE_STRUGGLE" && moveType !== "Mystery") {
    typeEff = typeEffInternal(moveType, typeEff);
    if (effect === "EFFECT_TWO_TYPED_MOVE") typeEff = typeEffInternal(TYPES[Number(move.argument)] ?? String(move.argument), typeEff);
  }
  const effectiveness = typeEff / 4096;
  if (typeEff === 0) return empty({ moveType, effectiveness: 0, note: "Doesn't affect the target." });

  // --- What happens to a hit that would KO (Cmd_adjustdamage, DoesDisguiseBlockMove) ---
  const defHold = holdEffect(def);
  const defFullHp = def.hp === def.stats.hp;
  const survival: Partial<DamageResult> = {};
  if (defHold === "HOLD_EFFECT_FOCUS_BAND") survival.focusBand = holdParam(def);
  if (defHold === "HOLD_EFFECT_FOCUS_SASH" && defFullHp) survival.hangsOn = "Focus Sash";
  else if (defAbility === "ABILITY_STURDY" && defFullHp) survival.hangsOn = "Sturdy";
  if (defAbility === "ABILITY_DISGUISE" && def.species === "SPECIES_MIMIKYU" && !def.transformed && move.power !== 0)
    survival.disguise = true;

  // --- Fixed damage: these scripts run typecalc (immunities count) but not damagecalc ---
  const fixed = (rolls: number[], note: string, extra: Partial<DamageResult> = {}): DamageResult => ({
    rolls, moveType, effectiveness: 1, basePower: 0, attack: 0, defense: 0, isCrit: false, critChance: 0,
    fixed: true, note, ...survival, ...extra,
  });
  const returned = (mult: number, what: string): DamageResult =>
    ctx.damageTaken
      ? fixed([div(ctx.damageTaken * mult, 100)], `${mult / 100}x the ${what}damage the user took.`)
      : empty({ moveType, note: `Returns ${mult / 100}x the ${what}damage the user took: enter that damage.` });
  if (!ctx.formulaOnly) switch (effect) {
    case "EFFECT_LEVEL_DAMAGE":
      return fixed([atk.level], "Damage equals the user's level.");
    case "EFFECT_PSYWAVE": // B_PSYWAVE_DMG = GEN_7: level * (50..150) / 100, 101 equally likely values
      return fixed(
        Array.from({ length: 101 }, (_, r) => div(atk.level * (r + 50), 100)),
        "50-150% of the user's level (101 equally likely values).",
      );
    case "EFFECT_DRAGON_RAGE":
      return fixed([40], "Always 40 damage.");
    case "EFFECT_SONICBOOM":
      return fixed([20], "Always 20 damage.");
    case "EFFECT_SUPER_FANG":
      return fixed([Math.max(1, div(def.hp, 2))], "Half the target's current HP.");
    case "EFFECT_ENDEAVOR":
      if (def.hp <= atk.hp) return empty({ moveType, note: "Fails: the target's HP is not higher than the user's." });
      return fixed([def.hp - atk.hp], "Brings the target down to the user's HP.");
    case "EFFECT_FINAL_GAMBIT":
      return fixed([atk.hp], "Damage equals the user's HP; the user faints.");
    case "EFFECT_COUNTER":
      return returned(200, "physical ");
    case "EFFECT_MIRROR_COAT":
      return returned(200, "special ");
    case "EFFECT_METAL_BURST":
      return returned(150, "physical or special ");
    case "EFFECT_BIDE":
      return returned(200, "");
    case "EFFECT_OHKO": {
      if (defAbility === "ABILITY_STURDY") return empty({ moveType, note: "Sturdy blocks one-hit KO moves." });
      if (atk.level < def.level) return empty({ moveType, note: "Fails: the target is a higher level." });
      const noGuard = atkAbility === "ABILITY_NO_GUARD" || defAbility === "ABILITY_NO_GUARD";
      // Lands if Random() % 100 + 1 < accuracy + level difference.
      const odds = move.accuracy + atk.level - def.level;
      const hitChance = noGuard ? 1 : Math.min(100, Math.max(0, odds - 1)) / 100;
      return fixed([def.hp], "One-hit KO.", { hitChance });
    }
  }

  // --- CalcCritChanceStage ---
  let critChance: number;
  const atkHoldForCrit = holdEffect(atk);
  const leek =
    atkHoldForCrit === "HOLD_EFFECT_LEEK" &&
    (baseSpeciesOf(atk.species) === "SPECIES_FARFETCHD" || atk.species === "SPECIES_SIRFETCHD");
  if (defenderSide.luckyChant) critChance = 0;
  else if (defAbility === "ABILITY_BATTLE_ARMOR" || defAbility === "ABILITY_SHELL_ARMOR") critChance = 0;
  else if (
    atk.laserFocus ||
    effect === "EFFECT_ALWAYS_CRIT" ||
    (atkAbility === "ABILITY_MERCILESS" && (def.status === "psn" || def.status === "tox")) ||
    moveId === "MOVE_SURGING_STRIKES" ||
    (flags.has("FLAG_HIGH_CRIT") && leek)
  ) {
    critChance = 1;
  } else {
    const critStage =
      2 * Number(!!atk.focusEnergy) +
      Number(flags.has("FLAG_HIGH_CRIT")) +
      Number(atkHoldForCrit === "HOLD_EFFECT_SCOPE_LENS") +
      2 * Number(atkHoldForCrit === "HOLD_EFFECT_LUCKY_PUNCH" && atk.species === "SPECIES_CHANSEY") +
      2 * Number(leek) +
      Number(atkAbility === "ABILITY_SUPER_LUCK");
    critChance = 1 / CRIT_ODDS[Math.min(critStage, CRIT_ODDS.length - 1)];
  }

  // --- Hit count (Cmd_setmultihitcounter, FLAG_TWO_STRIKES, Triple Kick, Surging Strikes) ---
  let hits: DamageResult["hits"];
  if (effect === "EFFECT_MULTI_HIT") {
    hits = atkAbility === "ABILITY_SKILL_LINK" ? [{ count: 5, chance: 1 }]
      : ctx.hitCount && ctx.hitCount >= 2 && ctx.hitCount <= 5 ? [{ count: ctx.hitCount, chance: 1 }]
      : MULTI_HIT_ODDS;
  }
  else if (flags.has("FLAG_TWO_STRIKES")) hits = [{ count: 2, chance: 1 }];
  else if (moveId === "MOVE_SURGING_STRIKES") hits = [{ count: 3, chance: 1 }];
  const extra: Partial<DamageResult> = { critChance, ...survival, ...(hits ? { hits } : {}) };

  let effectNote: string | undefined = categoryNote;
  if (ctx.formulaOnly) {
    // CalculateMoveDamage itself never fails a move.
  } else if (effect === "EFFECT_NATURAL_GIFT") {
    const itemNegated = atk.embargo || field.magicRoom || atkAbility === "ABILITY_KLUTZ";
    if (!atk.item || items[atk.item]?.pocket !== "POCKET_BERRIES" || itemNegated)
      return empty({ moveType, note: "Fails: the user needs a usable berry." });
  } else if (effect === "EFFECT_FLING") {
    if (!atk.item) return empty({ moveType, note: "Fails: the user has no held item." });
    effectNote = "Inclement never sets Fling's power (a 'todo' in CalcMoveBasePower), so it hits with power 1. Check in game.";
  } else if (effect === "EFFECT_TRIPLE_KICK") {
    // The hits are added up above; nothing to add here.
  }

  // --- CalcMoveBasePower ---
  let basePower = move.power;
  const totalSpeed = (b: Battler, side: { tailwind?: boolean }) => speedStat(b, side, ability(b), holdEffect(b), weatherHasEffect, weather, field.terrain);
  switch (effect) {
    case "EFFECT_ERUPTION":
      basePower = div(atk.hp * basePower, atk.stats.hp);
      break;
    case "EFFECT_FLAIL": {
      let frac = div(atk.hp * 48, atk.stats.hp) & 0xff;
      if (frac === 0 && atk.hp > 0) frac = 1;
      const table = [[1, 200], [4, 150], [9, 100], [16, 80], [32, 40], [48, 20]];
      basePower = (table.find(([max]) => frac <= max) ?? table[table.length - 1])[1];
      break;
    }
    case "EFFECT_RETURN":
      basePower = div(10 * (atk.friendship ?? 255), 25);
      break;
    case "EFFECT_FRUSTRATION":
      basePower = div(10 * (255 - (atk.friendship ?? 255)), 25);
      break;
    case "EFFECT_FURY_CUTTER":
      for (let i = 1; i < (ctx.furyCutterCount ?? 1); i++) basePower *= 2;
      break;
    case "EFFECT_ROLLOUT":
      for (let i = 1; i < (ctx.rolloutHit ?? 1); i++) basePower *= 2;
      if (atk.defenseCurl) basePower *= 2;
      break;
    case "EFFECT_MAGNITUDE":
      basePower = ctx.magnitudePower ?? 70;
      break;
    case "EFFECT_PRESENT":
      basePower = ctx.presentPower ?? 40;
      break;
    case "EFFECT_TRIPLE_KICK":
      basePower += ctx.tripleKickPower ?? 0;
      break;
    case "EFFECT_SPIT_UP":
      basePower = 100 * (atk.stockpile ?? 0);
      break;
    case "EFFECT_NATURAL_GIFT":
      basePower = (atk.item && items[atk.item]?.naturalGift?.power) || 0;
      break;
    case "EFFECT_BEAT_UP":
      basePower = ctx.beatUpPower ?? 1;
      break;
    case "EFFECT_REVENGE":
      if (ctx.hitByTargetThisTurn) basePower *= 2;
      break;
    case "EFFECT_WEATHER_BALL":
      if (weatherHasEffect && w !== "none") basePower *= 2;
      break;
    case "EFFECT_PURSUIT":
      if (ctx.targetSwitchingOut) basePower *= 2;
      break;
    case "EFFECT_WAKE_UP_SLAP":
      if (def.status === "slp" || ability(def) === "ABILITY_COMATOSE") basePower *= 2;
      break;
    case "EFFECT_SMELLINGSALT":
      if (def.status === "par") basePower *= 2;
      break;
    case "EFFECT_WRING_OUT":
      basePower = div(120 * def.hp, def.stats.hp);
      break;
    case "EFFECT_HEX":
      if (STATUS_ANY.has(def.status) || ability(def) === "ABILITY_COMATOSE") basePower *= 2;
      break;
    case "EFFECT_ASSURANCE":
      if (ctx.targetHurtThisTurn) basePower *= 2;
      break;
    case "EFFECT_TRUMP_CARD":
      // PP left after use is not tracked: assume full PP (the lowest power).
      basePower = 40;
      break;
    case "EFFECT_ACROBATICS":
      if (!atk.item || gemBoost) basePower *= 2;
      break;
    case "EFFECT_LOW_KICK": {
      const weight = battlerWeight(def, ability(def), holdEffect(def));
      const table = [[100, 20], [250, 40], [500, 60], [1000, 80], [2000, 100]];
      basePower = table.find(([min]) => min > weight)?.[1] ?? 120;
      break;
    }
    case "EFFECT_HEAT_CRASH": {
      const ratio = div(battlerWeight(atk, ability(atk), holdEffect(atk)), battlerWeight(def, ability(def), holdEffect(def)));
      const table = [40, 40, 60, 80, 100, 120];
      basePower = table[Math.min(ratio, table.length - 1)];
      break;
    }
    case "EFFECT_PUNISHMENT":
      basePower = Math.min(200, 60 + countStatIncreases(def, false) * 20);
      break;
    case "EFFECT_STORED_POWER":
      basePower += countStatIncreases(atk, true) * 20;
      break;
    case "EFFECT_ELECTRO_BALL": {
      const table = [40, 60, 80, 120, 150];
      const ratio = div(totalSpeed(atk, attackerSide), totalSpeed(def, defenderSide));
      basePower = table[Math.min(ratio, table.length - 1)];
      break;
    }
    case "EFFECT_GYRO_BALL":
      basePower = Math.min(150, div(25 * totalSpeed(def, defenderSide), totalSpeed(atk, attackerSide)) + 1);
      break;
    case "EFFECT_ECHOED_VOICE":
      if (ctx.sameMoveTurns) basePower = Math.min(200, basePower + basePower * ctx.sameMoveTurns);
      break;
    case "EFFECT_PAYBACK":
      // B_PAYBACK_SWITCH_BOOST >= GEN_5: no boost against a Pokémon that just switched in.
      if (ctx.movesLast && !def.justSwitchedIn) basePower *= 2;
      break;
    case "EFFECT_BOLT_BEAK":
      if (ctx.movesFirst) basePower *= 2;
      break;
    case "EFFECT_LASH_OUT":
      if (ctx.statFellThisTurn) basePower *= 2;
      break;
    case "EFFECT_EXPLOSION":
      if (moveId === "MOVE_MISTY_EXPLOSION" && field.terrain === "misty" && isGrounded(atk))
        basePower = mulModifier(basePower, uq(1.5));
      break;
    case "EFFECT_GRAV_APPLE":
      if (field.gravity) basePower = mulModifier(basePower, uq(1.5));
      break;
    case "EFFECT_TERRAIN_PULSE":
      if (field.terrain !== "none" && isGrounded(atk)) basePower *= 2;
      break;
  }
  if (moveId === "MOVE_WATER_SHURIKEN" && atk.species === "SPECIES_GRENINJA_ASH") basePower = 20;
  basePower &= 0xffff;
  if (basePower === 0) basePower = 1;

  // --- CalcMoveBasePowerAfterModifiers ---
  let modifier = uq(1);
  const contact = isMoveMakingContact(move, flags, atkAbility, hold);
  switch (atkAbility) {
    case "ABILITY_TECHNICIAN":
      if (basePower <= 60) modifier = mulModifier(modifier, uq(1.5));
      break;
    case "ABILITY_FLARE_BOOST":
      if (atk.status === "brn" && isSpecial) modifier = mulModifier(modifier, uq(1.5));
      break;
    case "ABILITY_TOXIC_BOOST":
      if ((atk.status === "psn" || atk.status === "tox") && isPhysical) modifier = mulModifier(modifier, uq(1.5));
      break;
    case "ABILITY_RECKLESS":
      if (flags.has("FLAG_RECKLESS_BOOST")) modifier = mulModifier(modifier, uq(1.2));
      break;
    case "ABILITY_IRON_FIST":
    case "ABILITY_POWER_FISTS":
      if (flags.has("FLAG_IRON_FIST_BOOST")) modifier = mulModifier(modifier, uq(1.2));
      break;
    case "ABILITY_KEEN_EDGE":
      if (flags.has("FLAG_KEEN_EDGE_BOOST")) modifier = mulModifier(modifier, uq(1.3));
      break;
    case "ABILITY_SHEER_FORCE":
      if (flags.has("FLAG_SHEER_FORCE_BOOST")) modifier = mulModifier(modifier, uq(1.3));
      break;
    case "ABILITY_SAND_FORCE":
      if ((moveType === "Steel" || moveType === "Rock" || moveType === "Ground") && weatherIs("sandAny"))
        modifier = mulModifier(modifier, uq(1.3));
      break;
    case "ABILITY_RIVALRY": {
      const ga = atk.gender ?? "N";
      const gd = def.gender ?? "N";
      if (ga !== "N" && gd !== "N") modifier = mulModifier(modifier, ga === gd ? uq(1.25) : uq(0.75));
      break;
    }
    case "ABILITY_ANALYTIC":
      if (ctx.movesLast && moveId !== "MOVE_FUTURE_SIGHT" && moveId !== "MOVE_DOOM_DESIRE")
        modifier = mulModifier(modifier, uq(1.3));
      break;
    case "ABILITY_TOUGH_CLAWS":
      if (contact) modifier = mulModifier(modifier, uq(1.3));
      break;
    case "ABILITY_STRONG_JAW":
      if (flags.has("FLAG_STRONG_JAW_BOOST")) modifier = mulModifier(modifier, uq(1.5));
      break;
    case "ABILITY_MEGA_LAUNCHER":
      if (flags.has("FLAG_MEGA_LAUNCHER_BOOST")) modifier = mulModifier(modifier, uq(1.5));
      break;
    case "ABILITY_WATER_BUBBLE":
      if (moveType === "Water") modifier = mulModifier(modifier, uq(2));
      break;
    case "ABILITY_STEELWORKER":
      if (moveType === "Steel") modifier = mulModifier(modifier, uq(1.5));
      break;
    case "ABILITY_PIXILATE":
      if (moveType === "Fairy" && ateBoost) modifier = mulModifier(modifier, uq(1.2));
      break;
    case "ABILITY_GALVANIZE":
      if (moveType === "Electric" && ateBoost) modifier = mulModifier(modifier, uq(1.2));
      break;
    case "ABILITY_REFRIGERATE":
      if (moveType === "Ice" && ateBoost) modifier = mulModifier(modifier, uq(1.2));
      break;
    case "ABILITY_AERILATE":
      if (moveType === "Flying" && ateBoost) modifier = mulModifier(modifier, uq(1.2));
      break;
    case "ABILITY_NORMALIZE":
      if (moveType === "Normal" && ateBoost) modifier = mulModifier(modifier, uq(1.2));
      break;
    case "ABILITY_PUNK_ROCK":
      if (flags.has("FLAG_SOUND")) modifier = mulModifier(modifier, uq(1.3));
      break;
    case "ABILITY_STEELY_SPIRIT":
      if (moveType === "Steel") modifier = mulModifier(modifier, uq(1.5));
      break;
    case "ABILITY_TRANSISTOR":
      if (moveType === "Electric") modifier = mulModifier(modifier, uq(1.5));
      break;
    case "ABILITY_DRAGONS_MAW":
      if (moveType === "Dragon") modifier = mulModifier(modifier, uq(1.5));
      break;
    case "ABILITY_LIQUID_VOICE":
      if (flags.has("FLAG_SOUND")) modifier = mulModifier(modifier, uq(1.2));
      // The source has no break here and falls into Gorilla Tactics: Liquid Voice also boosts physical moves.
      if (isPhysical) modifier = mulModifier(modifier, uq(1.5));
      break;
    case "ABILITY_GORILLA_TACTICS":
      if (isPhysical) modifier = mulModifier(modifier, uq(1.5));
      break;
  }
  if ((onField("ABILITY_DARK_AURA") && moveType === "Dark") || (onField("ABILITY_FAIRY_AURA") && moveType === "Fairy")) {
    modifier = mulModifier(modifier, onField("ABILITY_AURA_BREAK") ? uq(0.75) : uq(1.33));
  }
  if (atkAlly) {
    switch (ability(atkAlly)) {
      case "ABILITY_BATTERY":
        if (isSpecial) modifier = mulModifier(modifier, uq(1.3));
        break;
      case "ABILITY_POWER_SPOT":
        modifier = mulModifier(modifier, uq(1.3));
        break;
      case "ABILITY_STEELY_SPIRIT":
        if (moveType === "Steel") modifier = mulModifier(modifier, uq(1.5));
        break;
    }
  }
  switch (defAbility) {
    case "ABILITY_HEATPROOF":
    case "ABILITY_WATER_BUBBLE":
      if (moveType === "Fire") modifier = mulModifier(modifier, uq(0.5));
      break;
    case "ABILITY_DRY_SKIN":
      if (moveType === "Fire") modifier = mulModifier(modifier, uq(1.25));
      break;
    case "ABILITY_FLUFFY":
      if (contact) modifier = mulModifier(modifier, uq(0.5));
      if (moveType === "Fire") modifier = mulModifier(modifier, uq(2));
      break;
  }
  const holdModifier = uq(1) + percentToModifier(Math.min(holdParam(atk), 100));
  const atkSpecies = atk.species;
  switch (hold) {
    case "HOLD_EFFECT_MUSCLE_BAND":
      if (isPhysical) modifier = mulModifier(modifier, holdModifier);
      break;
    case "HOLD_EFFECT_WISE_GLASSES":
      if (isSpecial) modifier = mulModifier(modifier, holdModifier);
      break;
    case "HOLD_EFFECT_LUSTROUS_ORB":
      if (atkSpecies === "SPECIES_PALKIA" && (moveType === "Water" || moveType === "Dragon"))
        modifier = mulModifier(modifier, holdModifier);
      break;
    case "HOLD_EFFECT_ADAMANT_ORB":
      if (atkSpecies === "SPECIES_DIALGA" && (moveType === "Steel" || moveType === "Dragon"))
        modifier = mulModifier(modifier, holdModifier);
      break;
    case "HOLD_EFFECT_GRISEOUS_ORB":
      if (atkSpecies === "SPECIES_GIRATINA" && (moveType === "Ghost" || moveType === "Dragon"))
        modifier = mulModifier(modifier, holdModifier);
      break;
    case "HOLD_EFFECT_SOUL_DEW":
      // B_SOUL_DEW_BOOST = GEN_3: special moves of Latias / Latios
      if ((atkSpecies === "SPECIES_LATIAS" || atkSpecies === "SPECIES_LATIOS") && isSpecial)
        modifier = mulModifier(modifier, holdModifier);
      break;
    case "HOLD_EFFECT_GEMS":
      if (gemBoost && atk.item) modifier = mulModifier(modifier, uq(1) + percentToModifier(gemParam));
      break;
    case "HOLD_EFFECT_PLATE":
      if (atk.item && TYPES[items[atk.item]?.secondaryId ?? -1] === moveType) modifier = mulModifier(modifier, holdModifier);
      break;
    default:
      if (TYPE_POWER_ITEMS[hold] === moveType) modifier = mulModifier(modifier, holdModifier);
  }
  switch (effect) {
    case "EFFECT_FACADE":
      if (["brn", "psn", "tox", "par"].includes(atk.status)) modifier = mulModifier(modifier, uq(2));
      break;
    case "EFFECT_BRINE":
      if (def.hp <= div(def.stats.hp, 2)) modifier = mulModifier(modifier, uq(2));
      break;
    case "EFFECT_VENOSHOCK":
      if (def.status === "psn" || def.status === "tox") modifier = mulModifier(modifier, uq(2));
      break;
    case "EFFECT_RETALIATE":
      if (ctx.allyFaintedLastTurn) modifier = mulModifier(modifier, uq(2));
      break;
    case "EFFECT_SOLARBEAM":
      if (weatherAffects(atk, "hailAny", "sandAny", "rainAny") && atkAbility !== "ABILITY_CHLOROPLAST")
        modifier = mulModifier(modifier, uq(0.5));
      break;
    case "EFFECT_STOMPING_TANTRUM":
      if (ctx.lastMoveFailed) modifier = mulModifier(modifier, uq(2));
      break;
    case "EFFECT_BULLDOZE":
    case "EFFECT_MAGNITUDE":
    case "EFFECT_EARTHQUAKE":
      if (field.terrain === "grassy" && !isSemiInvulnerable(def)) modifier = mulModifier(modifier, uq(0.5));
      break;
    case "EFFECT_KNOCK_OFF":
      if (def.item && canLoseItem(def, def.item)) modifier = mulModifier(modifier, uq(1.5));
      break;
  }
  if (ctx.helpingHand) modifier = mulModifier(modifier, uq(1.5));
  if (atk.charged && moveType === "Electric") modifier = mulModifier(modifier, uq(2));
  if (ctx.meFirst) modifier = mulModifier(modifier, uq(1.5));
  // B_TERRAIN_TYPE_BOOST = GEN_8: 1.3x
  if (field.terrain === "grassy" && moveType === "Grass" && isGrounded(atk) && !isSemiInvulnerable(atk))
    modifier = mulModifier(modifier, uq(1.3));
  if (field.terrain === "misty" && moveType === "Dragon" && isGrounded(def) && !isSemiInvulnerable(def))
    modifier = mulModifier(modifier, uq(0.5));
  if (field.terrain === "electric" && moveType === "Electric" && isGrounded(atk) && !isSemiInvulnerable(atk))
    modifier = mulModifier(modifier, uq(1.3));
  if (field.terrain === "psychic" && moveType === "Psychic" && isGrounded(atk) && !isSemiInvulnerable(atk))
    modifier = mulModifier(modifier, uq(1.3));
  const movePower = ctx.fixedBasePower
    ? ctx.fixedBasePower & 0xffff
    : applyModifier(modifier, basePower) & 0xffff; // gBattleMovePower is a u16

  // --- CalcAttackStat ---
  let atkStat: number;
  let atkStage: number;
  if (effect === "EFFECT_FOUL_PLAY") {
    atkStat = isPhysical ? def.stats.atk : def.stats.spa;
    atkStage = stage(def, isPhysical ? "atk" : "spa");
  } else if (effect === "EFFECT_BODY_PRESS") {
    atkStat = atk.stats.def;
    atkStage = stage(atk, "def");
  } else {
    atkStat = isPhysical ? atk.stats.atk : atk.stats.spa;
    atkStage = stage(atk, isPhysical ? "atk" : "spa");
  }
  if (isCrit && atkStage < 6) atkStage = 6;
  if (defAbility === "ABILITY_UNAWARE") atkStage = 6;
  atkStat = div(atkStat * STAT_STAGE_RATIOS[atkStage][0], STAT_STAGE_RATIOS[atkStage][1]);
  modifier = uq(1);
  const pinch = atk.hp <= div(atk.stats.hp, 3);
  const pinchBoost = (type: string) => {
    if (moveType === type) modifier = mulModifier(modifier, pinch ? uq(1.5) : uq(1.2));
  };
  switch (atkAbility) {
    case "ABILITY_HUGE_POWER":
    case "ABILITY_PURE_POWER":
      if (isPhysical) modifier = mulModifier(modifier, uq(2));
      break;
    case "ABILITY_SLOW_START":
      if (atk.slowStartActive) modifier = mulModifier(modifier, uq(0.5));
      break;
    case "ABILITY_SOLAR_POWER":
      if (isSpecial && weatherAffects(atk, "sunAny")) modifier = mulModifier(modifier, uq(1.5));
      break;
    case "ABILITY_DEFEATIST":
      if (atk.hp <= div(atk.stats.hp, 2)) modifier = mulModifier(modifier, uq(0.5));
      break;
    case "ABILITY_FLASH_FIRE":
      if (moveType === "Fire" && atk.flashFire) modifier = mulModifier(modifier, uq(1.5));
      break;
    case "ABILITY_SWARM":
      pinchBoost("Bug");
      break;
    case "ABILITY_TORRENT":
      pinchBoost("Water");
      break;
    case "ABILITY_BLAZE":
      pinchBoost("Fire");
      break;
    case "ABILITY_OVERGROW":
      pinchBoost("Grass");
      break;
    case "ABILITY_VENGEANCE":
      pinchBoost("Ghost");
      break;
    case "ABILITY_FLOWER_GIFT":
      if (atkSpecies === "SPECIES_CHERRIM" && weatherAffects(atk, "sunAny") && isPhysical)
        modifier = mulModifier(modifier, uq(1.5));
      break;
    case "ABILITY_HUSTLE":
      if (isPhysical) modifier = mulModifier(modifier, uq(1.5));
      break;
    case "ABILITY_STAKEOUT":
      if (def.justSwitchedIn) modifier = mulModifier(modifier, uq(2));
      break;
    case "ABILITY_WHITEOUT":
      if (moveType === "Ice" && weatherIs("hailAny")) modifier = mulModifier(modifier, uq(1.5));
      break;
    case "ABILITY_GUTS":
      if (STATUS_ANY.has(atk.status) && isPhysical) modifier = mulModifier(modifier, uq(1.5));
      break;
    case "ABILITY_PLUS":
    case "ABILITY_MINUS":
      // No special-move check in the source: Plus and Minus boost physical moves too.
      if (atkAlly && ["ABILITY_PLUS", "ABILITY_MINUS"].includes(ability(atkAlly))) modifier = mulModifier(modifier, uq(1.5));
      break;
  }
  switch (defAbility) {
    case "ABILITY_THICK_FAT":
      if (moveType === "Fire" || moveType === "Ice") modifier = mulModifier(modifier, uq(0.5));
      break;
    case "ABILITY_ICE_SCALES":
      // Also applied again in the final damage below: the game halves special damage twice.
      if (isSpecial) modifier = mulModifier(modifier, uq(0.5));
      break;
  }
  if (atkAlly && ability(atkAlly) === "ABILITY_FLOWER_GIFT" && atkAlly.species === "SPECIES_CHERRIM" &&
      weatherAffects(atkAlly, "sunAny") && isPhysical)
    modifier = mulModifier(modifier, uq(1.5));
  const atkBase = baseSpeciesOf(atkSpecies);
  switch (hold) {
    case "HOLD_EFFECT_THICK_CLUB":
      if ((atkBase === "SPECIES_CUBONE" || atkBase === "SPECIES_MAROWAK") && isPhysical) modifier = mulModifier(modifier, uq(2));
      break;
    case "HOLD_EFFECT_DEEP_SEA_TOOTH":
      if (atkSpecies === "SPECIES_CLAMPERL" && isSpecial) modifier = mulModifier(modifier, uq(2));
      break;
    case "HOLD_EFFECT_LIGHT_BALL":
      if (atkSpecies === "SPECIES_PIKACHU") modifier = mulModifier(modifier, uq(2));
      if (atkBase === "SPECIES_RAICHU") modifier = mulModifier(modifier, uq(1.5));
      break;
    case "HOLD_EFFECT_CHOICE_BAND":
      if (isPhysical) modifier = mulModifier(modifier, uq(1.5));
      break;
    case "HOLD_EFFECT_CHOICE_SPECS":
      if (isSpecial) modifier = mulModifier(modifier, uq(1.5));
      break;
  }
  const attack = applyModifier(modifier, atkStat);

  // --- CalcDefenseStat ---
  const defStats = field.wonderRoom ? { def: def.stats.spd, spd: def.stats.def } : { def: def.stats.def, spd: def.stats.spd };
  let defStat: number;
  let defStage: number;
  let usesDefStat: boolean;
  if (effect === "EFFECT_PSYSHOCK" || isPhysical) {
    defStat = defStats.def;
    defStage = stage(def, "def");
    usesDefStat = true;
  } else if (atk.ability === "ABILITY_POWER_FISTS" && flags.has("FLAG_IRON_FIST_BOOST")) {
    // Never reached for physical punches: the branch above catches them first.
    defStat = def.stats.spd;
    defStage = stage(def, "spd");
    usesDefStat = false;
  } else {
    defStat = defStats.spd;
    defStage = stage(def, "spd");
    usesDefStat = false;
  }
  if (isCrit && defStage > 6) defStage = 6;
  if (atkAbility === "ABILITY_UNAWARE") defStage = 6;
  if (flags.has("FLAG_STAT_STAGES_IGNORED")) defStage = 6;
  defStat = div(defStat * STAT_STAGE_RATIOS[defStage][0], STAT_STAGE_RATIOS[defStage][1]);
  modifier = uq(1);
  switch (defAbility) {
    case "ABILITY_MARVEL_SCALE":
      if (STATUS_ANY.has(def.status) && usesDefStat) modifier = mulModifier(modifier, uq(1.5));
      break;
    case "ABILITY_FUR_COAT":
      if (usesDefStat) modifier = mulModifier(modifier, uq(2));
      break;
    case "ABILITY_GRASS_PELT":
      if (field.terrain === "grassy" && usesDefStat) modifier = mulModifier(modifier, uq(1.5));
      break;
    case "ABILITY_FLOWER_GIFT":
      if (def.species === "SPECIES_CHERRIM" && weatherAffects(def, "sunAny") && !usesDefStat)
        modifier = mulModifier(modifier, uq(1.5));
      break;
    case "ABILITY_PUNK_ROCK":
      if (flags.has("FLAG_SOUND")) modifier = mulModifier(modifier, uq(2));
      break;
  }
  if (defAlly && ability(defAlly) === "ABILITY_FLOWER_GIFT" && defAlly.species === "SPECIES_CHERRIM" &&
      weatherAffects(defAlly, "sunAny") && !usesDefStat)
    modifier = mulModifier(modifier, uq(1.5));
  switch (holdEffect(def)) {
    case "HOLD_EFFECT_DEEP_SEA_SCALE":
      if (def.species === "SPECIES_CLAMPERL" && !usesDefStat) modifier = mulModifier(modifier, uq(2));
      break;
    case "HOLD_EFFECT_METAL_POWDER":
      if (def.species === "SPECIES_DITTO" && usesDefStat && !def.transformed) modifier = mulModifier(modifier, uq(2));
      break;
    case "HOLD_EFFECT_EVIOLITE":
      if (allSpecies[def.species]?.canEvolve) modifier = mulModifier(modifier, uq(1.5));
      break;
    case "HOLD_EFFECT_ASSAULT_VEST":
      if (!usesDefStat) modifier = mulModifier(modifier, uq(1.5));
      break;
    case "HOLD_EFFECT_SOUL_DEW":
      if ((def.species === "SPECIES_LATIAS" || def.species === "SPECIES_LATIOS") && !usesDefStat)
        modifier = mulModifier(modifier, uq(1.5));
      break;
  }
  if (isOfType(def, "Rock") && weatherIs("sandAny") && !usesDefStat) modifier = mulModifier(modifier, uq(1.5));
  if (isOfType(def, "Ice") && weatherIs("hailAny") && usesDefStat) modifier = mulModifier(modifier, uq(1.5));
  const defense = applyModifier(modifier, defStat);

  // --- CalculateMoveDamage: the base formula ---
  let dmg = div(atk.level * 2, 5) + 2;
  dmg *= movePower;
  dmg *= attack;
  dmg = div(dmg, Math.max(1, defense));
  dmg = div(dmg, 50) + 2;

  // --- CalcFinalDmg ---
  let finalModifier = uq(1);
  if (field.doubles && (move.target === "MOVE_TARGET_BOTH" || move.target === "MOVE_TARGET_FOES_AND_ALLY"))
    finalModifier = mulModifier(finalModifier, uq(0.75));
  finalModifier = mulModifier(finalModifier, typeEff);
  if (isCrit) dmg = applyModifier(uq(1.5), dmg);
  if (atk.status === "brn" && isPhysical && effect !== "EFFECT_FACADE" && atkAbility !== "ABILITY_GUTS")
    dmg = applyModifier(uq(0.5), dmg);
  if (weatherAffects(atk, "rainPermanent")) {
    if (moveType === "Fire") dmg = applyModifier(uq(0.5), dmg);
    else if (moveType === "Water") dmg = applyModifier(uq(1.2), dmg);
  } else if (weatherAffects(atk, "rainTemporary")) {
    if (moveType === "Fire") dmg = applyModifier(uq(0.5), dmg);
    else if (moveType === "Water") dmg = applyModifier(uq(1.5), dmg);
  } else if (weatherAffects(atk, "sunPermanent")) {
    if (moveType === "Fire") dmg = applyModifier(uq(1.2), dmg);
    else if (moveType === "Water") dmg = applyModifier(uq(0.5), dmg);
  } else if (weatherAffects(atk, "sunTemporary")) {
    if (moveType === "Fire") dmg = applyModifier(uq(1.5), dmg);
    else if (moveType === "Water") dmg = applyModifier(uq(0.5), dmg);
  }
  if (isOfType(atk, moveType) && moveId !== "MOVE_STRUGGLE")
    finalModifier = mulModifier(finalModifier, atkAbility === "ABILITY_ADAPTABILITY" ? uq(2) : uq(1.5));
  if (
    ((defenderSide.reflect && isPhysical) || (defenderSide.lightScreen && isSpecial) || defenderSide.auroraVeil) &&
    atkAbility !== "ABILITY_INFILTRATOR" &&
    !isCrit
  ) {
    finalModifier = mulModifier(finalModifier, field.doubles ? uq(0.66) : uq(0.5));
  }
  switch (atkAbility) {
    case "ABILITY_TINTED_LENS":
      if (typeEff <= uq(0.5)) finalModifier = mulModifier(finalModifier, uq(2));
      break;
    case "ABILITY_SNIPER":
      if (isCrit) finalModifier = mulModifier(finalModifier, uq(1.5));
      break;
    case "ABILITY_NEUROFORCE":
      if (typeEff >= uq(2)) finalModifier = mulModifier(finalModifier, uq(1.25));
      break;
  }
  switch (defAbility) {
    case "ABILITY_MULTISCALE":
    case "ABILITY_SHADOW_SHIELD":
      if (def.hp === def.stats.hp) finalModifier = mulModifier(finalModifier, uq(0.5));
      break;
    case "ABILITY_FILTER":
    case "ABILITY_SOLID_ROCK":
    case "ABILITY_PRISM_ARMOR":
      if (typeEff >= uq(2)) finalModifier = mulModifier(finalModifier, uq(0.75));
      break;
    case "ABILITY_ICE_SCALES":
      if (isSpecial) finalModifier = mulModifier(finalModifier, uq(0.5));
      break;
    case "ABILITY_PRISM_SCALES":
      if (isSpecial) finalModifier = mulModifier(finalModifier, uq(0.7));
      break;
  }
  if (defAlly && ability(defAlly) === "ABILITY_FRIEND_GUARD") finalModifier = mulModifier(finalModifier, uq(0.75));
  switch (hold) {
    case "HOLD_EFFECT_METRONOME": {
      const boost = Math.min((ctx.sameMoveTurns ?? 0) * holdParam(atk), 100);
      finalModifier = mulModifier(finalModifier, uq(1) + percentToModifier(boost));
      break;
    }
    case "HOLD_EFFECT_EXPERT_BELT":
      if (typeEff >= uq(2)) finalModifier = mulModifier(finalModifier, uq(1.2));
      break;
    case "HOLD_EFFECT_LIFE_ORB":
      finalModifier = mulModifier(finalModifier, uq(1.3));
      break;
  }
  if (holdEffect(def) === "HOLD_EFFECT_RESIST_BERRY") {
    const berryType = TYPES[holdParam(def)];
    const unnerved =
      items[def.item!]?.pocket === "POCKET_BERRIES" &&
      ["ABILITY_UNNERVE", "ABILITY_AS_ONE_ICE_RIDER", "ABILITY_AS_ONE_SHADOW_RIDER"].includes(atkAbility);
    if (moveType === berryType && (moveType === "Normal" || typeEff >= uq(2)) && !unnerved) {
      finalModifier = mulModifier(finalModifier, defAbility === "ABILITY_RIPEN" ? uq(0.25) : uq(0.5));
    }
  }
  if (flags.has("FLAG_DMG_MINIMIZE") && def.minimized) finalModifier = mulModifier(finalModifier, uq(2));
  if (flags.has("FLAG_DMG_UNDERGROUND") && def.underground) finalModifier = mulModifier(finalModifier, uq(2));
  if (flags.has("FLAG_DMG_UNDERWATER") && def.underwater) finalModifier = mulModifier(finalModifier, uq(2));
  if (flags.has("FLAG_DMG_2X_IN_AIR") && def.onAir) finalModifier = mulModifier(finalModifier, uq(2));
  dmg = applyModifier(finalModifier, dmg);
  if (dmg === 0) dmg = 1;

  // --- Random factor, last: dmg * (100 - Random() % 16) / 100 ---
  const rolls: number[] = [];
  for (let r = 15; r >= 0; r--) rolls.push(Math.max(1, div(dmg * (100 - r), 100)));

  return { rolls, moveType, effectiveness, basePower: movePower, attack, defense, isCrit, ...extra, critChance, ...(effectNote ? { note: effectNote } : {}) };
}

// ---------- Helpers ----------

/** Effects that set the power themselves, so a 0 or 1 in the move table is not "no damage". */
const POWER_FROM_EFFECT = new Set(["EFFECT_LOW_KICK", "EFFECT_HEAT_CRASH", "EFFECT_FLAIL", "EFFECT_RETURN",
  "EFFECT_FRUSTRATION", "EFFECT_MAGNITUDE", "EFFECT_PRESENT", "EFFECT_SPIT_UP", "EFFECT_WRING_OUT",
  "EFFECT_TRUMP_CARD", "EFFECT_PUNISHMENT", "EFFECT_ELECTRO_BALL", "EFFECT_GYRO_BALL", "EFFECT_ERUPTION", "EFFECT_METAL_BURST"]);

/** sHoldEffectToType */
const TYPE_POWER_ITEMS: Record<string, string> = {
  HOLD_EFFECT_BUG_POWER: "Bug", HOLD_EFFECT_STEEL_POWER: "Steel", HOLD_EFFECT_GROUND_POWER: "Ground",
  HOLD_EFFECT_ROCK_POWER: "Rock", HOLD_EFFECT_GRASS_POWER: "Grass", HOLD_EFFECT_DARK_POWER: "Dark",
  HOLD_EFFECT_FIGHTING_POWER: "Fighting", HOLD_EFFECT_ELECTRIC_POWER: "Electric", HOLD_EFFECT_WATER_POWER: "Water",
  HOLD_EFFECT_FLYING_POWER: "Flying", HOLD_EFFECT_POISON_POWER: "Poison", HOLD_EFFECT_ICE_POWER: "Ice",
  HOLD_EFFECT_GHOST_POWER: "Ghost", HOLD_EFFECT_PSYCHIC_POWER: "Psychic", HOLD_EFFECT_FIRE_POWER: "Fire",
  HOLD_EFFECT_DRAGON_POWER: "Dragon", HOLD_EFFECT_NORMAL_POWER: "Normal", HOLD_EFFECT_FAIRY_POWER: "Fairy",
};

/** IsMoveMakingContact */
function isMoveMakingContact(_move: Move, flags: Set<string>, atkAbility: string, hold: string): boolean {
  if (!flags.has("FLAG_MAKES_CONTACT")) return false;
  if (atkAbility === "ABILITY_LONG_REACH") return false;
  if (hold === "HOLD_EFFECT_PROTECTIVE_PADS") return false;
  return true;
}

/** GetBattlerWeight, in hectograms. */
function battlerWeight(b: Battler, ability: string, hold: string): number {
  let weight = allSpecies[b.species]?.weight ?? 1;
  if (ability === "ABILITY_HEAVY_METAL") weight *= 2;
  else if (ability === "ABILITY_LIGHT_METAL") weight = div(weight, 2);
  if (hold === "HOLD_EFFECT_FLOAT_STONE") weight = div(weight, 2);
  for (let i = 0; i < (b.autotomizeCount ?? 0); i++) {
    if (weight > 1000) weight -= 1000;
    else {
      weight = 1;
      break;
    }
  }
  return weight || 1;
}

/** CountBattlerStatIncreases */
function countStatIncreases(b: Battler, countEvasionAcc: boolean): number {
  let n = 0;
  for (const [k, v] of Object.entries(b.stages ?? {})) {
    if ((k === "acc" || k === "eva") && !countEvasionAcc) continue;
    if (v > 0) n += v;
  }
  return n;
}

/** CanBattlerGetOrLoseItem */
function canLoseItem(b: Battler, item: string): boolean {
  const base = allSpecies[b.species]?.baseSpecies ?? b.species;
  const hold = items[item]?.holdEffect;
  if (item === "ITEM_ENIGMA_BERRY") return false;
  if (base === "SPECIES_KYOGRE" && item === "ITEM_BLUE_ORB") return false;
  if (base === "SPECIES_GROUDON" && item === "ITEM_RED_ORB") return false;
  if (hold === "HOLD_EFFECT_MEGA_STONE" && allSpecies[base]?.megas?.[item]) return false;
  if (base === "SPECIES_GIRATINA" && item === "ITEM_GRISEOUS_ORB") return false;
  if (base === "SPECIES_GENESECT" && hold === "HOLD_EFFECT_DRIVE") return false;
  if (base === "SPECIES_SILVALLY" && hold === "HOLD_EFFECT_MEMORY") return false;
  if (base === "SPECIES_ARCEUS" && hold === "HOLD_EFFECT_PLATE") return false;
  if (hold === "HOLD_EFFECT_Z_CRYSTAL") return false;
  return true;
}

/** GetBattlerTotalSpeedStat (battle_main.c) */
export function speedStat(
  b: Battler,
  side: { tailwind?: boolean },
  ability: string,
  hold: string,
  weatherHasEffect: boolean,
  weather: { rainAny: boolean; sunAny: boolean; sandAny: boolean; hailAny: boolean },
  terrain: string,
): number {
  let speed = b.stats.spe;
  if (weatherHasEffect) {
    if (ability === "ABILITY_SWIFT_SWIM" && hold !== "HOLD_EFFECT_UTILITY_UMBRELLA" && weather.rainAny) speed *= 2;
    else if (ability === "ABILITY_CHLOROPHYLL" && hold !== "HOLD_EFFECT_UTILITY_UMBRELLA" && weather.sunAny) speed *= 2;
    else if (ability === "ABILITY_SAND_RUSH" && weather.sandAny) speed *= 2;
    else if (ability === "ABILITY_SLUSH_RUSH" && weather.hailAny) speed *= 2;
  }
  if (ability === "ABILITY_QUICK_FEET" && b.status !== "none") speed = div(speed * 150, 100);
  else if (ability === "ABILITY_SURGE_SURFER" && terrain === "electric") speed *= 2;
  else if (ability === "ABILITY_SLOW_START" && b.slowStartActive) speed = div(speed, 2);
  const st = (b.stages?.spe ?? 0) + 6;
  speed = div(speed * STAT_STAGE_RATIOS[st][0], STAT_STAGE_RATIOS[st][1]);
  if (hold === "HOLD_EFFECT_MACHO_BRACE" || hold === "HOLD_EFFECT_POWER_ITEM") speed = div(speed, 2);
  else if (hold === "HOLD_EFFECT_IRON_BALL") speed = div(speed, 2);
  else if (hold === "HOLD_EFFECT_CHOICE_SCARF") speed = div(speed * 150, 100);
  else if (hold === "HOLD_EFFECT_QUICK_POWDER" && b.species === "SPECIES_DITTO" && !b.transformed) speed *= 2;
  if (side.tailwind) speed *= 2;
  if (b.unburden) speed *= 2;
  if (b.status === "par" && ability !== "ABILITY_QUICK_FEET") speed = div(speed, 2);
  return speed;
}

/**
 * A battler's Speed in battle (GetBattlerTotalSpeedStat): weather abilities, Quick Feet, stat stages, items,
 * Tailwind, paralysis. `others` are the other battlers on the field (Cloud Nine / Air Lock).
 */
export function battleSpeed(b: Battler, side: { tailwind?: boolean }, field: Battle["field"], others: (Battler | undefined)[]): number {
  const all = [b, ...others].filter((x): x is Battler => !!x);
  const weatherHasEffect = !all.some((x) => x.ability === "ABILITY_CLOUD_NINE" || x.ability === "ABILITY_AIR_LOCK");
  const hold = b.embargo || field.magicRoom || b.ability === "ABILITY_KLUTZ" ? "HOLD_EFFECT_NONE"
    : (b.item && items[b.item]?.holdEffect) || "HOLD_EFFECT_NONE";
  const w = field.weather;
  return speedStat(b, side, b.ability, hold, weatherHasEffect,
    { rainAny: w === "rain", sunAny: w === "sun", sandAny: w === "sand", hailAny: w === "hail" }, field.terrain);
}
