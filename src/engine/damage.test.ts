// Tests for the ported damage formula. Expected numbers are worked out by hand from the
// source's formula (comments show the steps), so they check the port, not the game itself:
// checking against the game is build step 4 (emulator).

import { test } from "node:test";
import assert from "node:assert/strict";
import { calculateDamage } from "./damage.ts";
import { koSummary } from "./ko.ts";
import { calcStats } from "./stats.ts";
import type { Battle, Battler, Field } from "./battle.ts";
import type { Stats } from "../data/inclement.ts";

const IV31: Stats = { hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 31 };
const EV0: Stats = { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 };

function mon(species: string, ability: string, extra: Partial<Battler> = {}): Battler {
  const stats = calcStats(species, 50, IV31, EV0, "Hardy");
  return { species, level: 50, stats, hp: stats.hp, ability, item: null, status: "none", ...extra };
}
const calm: Field = { weather: "none", weatherSource: "move", terrain: "none" };
function battle(attacker: Battler, defender: Battler, field: Partial<Field> = {}): Battle {
  return { attacker, defender, field: { ...calm, ...field }, attackerSide: {}, defenderSide: {} };
}
const maxRoll = (b: Battle, move: string) => {
  const r = calculateDamage(b, move).rolls;
  return r[r.length - 1];
};

test("stats: level 50, 31 IVs, no EVs", () => {
  // Swampert 100/110/90/85/90/60: HP (200+31)*50/100+60 = 175; Atk (220+31)*50/100+5 = 130 ...
  assert.deepEqual(calcStats("SPECIES_SWAMPERT", 50, IV31, EV0, "Hardy"), {
    hp: 175, atk: 130, def: 110, spa: 105, spd: 110, spe: 80,
  });
  // Garchomp Adamant: Atk (260+31)*50/100+5 = 150, *110/100 = 165; SpA (160+31)*50/100+5 = 100, *90/100 = 90
  const g = calcStats("SPECIES_GARCHOMP", 50, IV31, EV0, "Adamant");
  assert.equal(g.atk, 165);
  assert.equal(g.spa, 90);
});

test("base formula: Swampert Earthquake vs Metagross", () => {
  // 22*100*130/150 = 1906, /50+2 = 40; final modifier 2x (Steel) * 1.5 STAB = 12288 → 120
  const r = calculateDamage(battle(mon("SPECIES_SWAMPERT", "ABILITY_DAMP"), mon("SPECIES_METAGROSS", "ABILITY_CLEAR_BODY")), "MOVE_EARTHQUAKE");
  assert.equal(r.effectiveness, 2);
  assert.equal(r.rolls.length, 16);
  assert.equal(r.rolls[0], 102); // 120 * 85 / 100
  assert.equal(r.rolls[15], 120);
});

test("weather from an ability boosts 1.2x, from a move 1.5x", () => {
  const kyogre = mon("SPECIES_KYOGRE", "ABILITY_DRIZZLE");
  const swampert = mon("SPECIES_SWAMPERT", "ABILITY_DAMP");
  // 22*90*170/110 = 3060 → 63; rain x1.2 → 76 (x1.5 → 95); then 0.5*2 (types) * 1.5 STAB
  assert.equal(maxRoll(battle(kyogre, swampert, { weather: "rain", weatherSource: "ability" }), "MOVE_SURF"), 114);
  assert.equal(maxRoll(battle(kyogre, swampert, { weather: "rain", weatherSource: "move" }), "MOVE_SURF"), 143);
});

test("Torrent: 1.2x at any HP, 1.5x at a third or less", () => {
  const metagross = mon("SPECIES_METAGROSS", "ABILITY_CLEAR_BODY");
  const full = mon("SPECIES_SWAMPERT", "ABILITY_TORRENT");
  assert.equal(maxRoll(battle(mon("SPECIES_SWAMPERT", "ABILITY_DAMP"), metagross), "MOVE_SURF"), 59);
  assert.equal(maxRoll(battle(full, metagross), "MOVE_SURF"), 71); // SpA 105 → 126
  assert.equal(maxRoll(battle({ ...full, hp: 58 }, metagross), "MOVE_SURF"), 87); // SpA 105 → 158
});

test("Ice Scales halves special damage twice", () => {
  const kyogre = mon("SPECIES_KYOGRE", "ABILITY_DRIZZLE");
  // Without: 22*90*170/110 → 63, x0.5 (Ice vs Ice) = 32
  assert.equal(maxRoll(battle(kyogre, mon("SPECIES_FROSMOTH", "ABILITY_SHIELD_DUST")), "MOVE_ICE_BEAM"), 32);
  // With: SpA 170 → 85, 22*90*85/110 → 32; x0.5 (type) x0.5 (Ice Scales again) = 1024 → 8
  assert.equal(maxRoll(battle(kyogre, mon("SPECIES_FROSMOTH", "ABILITY_ICE_SCALES")), "MOVE_ICE_BEAM"), 8);
});

test("Liquid Voice also boosts physical moves 1.5x (missing break in the source)", () => {
  const snorlax = mon("SPECIES_SNORLAX", "ABILITY_IMMUNITY");
  // Berserk: 22*85*94/85 = 2068 → 43. Liquid Voice: power 85 → 128, 22*128*94/85 → 64
  assert.equal(maxRoll(battle(mon("SPECIES_PRIMARINA", "ABILITY_BERSERK"), snorlax), "MOVE_BODY_SLAM"), 43);
  assert.equal(maxRoll(battle(mon("SPECIES_PRIMARINA", "ABILITY_LIQUID_VOICE"), snorlax), "MOVE_BODY_SLAM"), 64);
  // Sound moves become Water
  const r = calculateDamage(battle(mon("SPECIES_PRIMARINA", "ABILITY_LIQUID_VOICE"), snorlax), "MOVE_HYPER_VOICE");
  assert.equal(r.moveType, "Water");
});

test("immunities and absorbing abilities", () => {
  const lanturn = mon("SPECIES_LANTURN", "ABILITY_VOLT_ABSORB");
  const kyogre = mon("SPECIES_KYOGRE", "ABILITY_DRIZZLE");
  assert.deepEqual(calculateDamage(battle(kyogre, lanturn), "MOVE_THUNDERBOLT").rolls, []);
  assert.deepEqual(calculateDamage(battle(mon("SPECIES_SWAMPERT", "ABILITY_DAMP"), mon("SPECIES_PIDGEOT", "ABILITY_KEEN_EYE")), "MOVE_EARTHQUAKE").rolls, []);
  // Mold Breaker ignores Volt Absorb
  const breaker = mon("SPECIES_KYOGRE", "ABILITY_MOLD_BREAKER");
  assert.equal(calculateDamage(battle(breaker, lanturn), "MOVE_THUNDERBOLT").rolls.length, 16);
});

test("hail raises Ice types' Defense 1.5x", () => {
  const swampert = mon("SPECIES_SWAMPERT", "ABILITY_DAMP");
  const aboma = mon("SPECIES_ABOMASNOW", "ABILITY_SOUNDPROOF");
  const clear = maxRoll(battle(swampert, aboma), "MOVE_EARTHQUAKE");
  const hail = maxRoll(battle(swampert, aboma, { weather: "hail", weatherSource: "move" }), "MOVE_EARTHQUAKE");
  assert.ok(hail < clear, `${hail} < ${clear}`);
});

test("status moves do no damage", () => {
  const r = calculateDamage(battle(mon("SPECIES_SWAMPERT", "ABILITY_DAMP"), mon("SPECIES_METAGROSS", "ABILITY_CLEAR_BODY")), "MOVE_PROTECT");
  assert.deepEqual(r.rolls, []);
});

// ---------- Fixed damage, one-hit KO and counter moves (battle_script_commands.c) ----------

const swampert = () => mon("SPECIES_SWAMPERT", "ABILITY_DAMP");
const metagross = () => mon("SPECIES_METAGROSS", "ABILITY_CLEAR_BODY");

test("fixed damage: level, 40, 20, half HP, Endeavor, Psywave", () => {
  const b = battle(swampert(), metagross()); // Metagross HP 155
  assert.deepEqual(calculateDamage(b, "MOVE_SEISMIC_TOSS").rolls, [50]);
  assert.deepEqual(calculateDamage(b, "MOVE_DRAGON_RAGE").rolls, [40]);
  assert.deepEqual(calculateDamage(b, "MOVE_SONIC_BOOM").rolls, [20]);
  assert.deepEqual(calculateDamage(b, "MOVE_SUPER_FANG").rolls, [77]);
  const low = battle(swampert(), metagross());
  low.attacker.hp = 50;
  assert.deepEqual(calculateDamage(low, "MOVE_ENDEAVOR").rolls, [105]);
  assert.equal(calculateDamage(b, "MOVE_ENDEAVOR").rolls.length, 0); // 175 >= 155: fails
  const psy = calculateDamage(b, "MOVE_PSYWAVE").rolls;
  assert.equal(psy.length, 101);
  assert.equal(psy[0], 25); // 50 * 50 / 100
  assert.equal(psy[100], 75); // 50 * 150 / 100
  // Immunities still count: Seismic Toss on a Ghost, Night Shade on a Normal type.
  assert.equal(calculateDamage(battle(swampert(), mon("SPECIES_GENGAR", "ABILITY_CURSED_BODY")), "MOVE_SEISMIC_TOSS").rolls.length, 0);
  assert.equal(calculateDamage(battle(swampert(), mon("SPECIES_SNORLAX", "ABILITY_THICK_FAT")), "MOVE_NIGHT_SHADE").rolls.length, 0);
});

test("one-hit KO moves: accuracy + level difference, Sturdy, higher level", () => {
  const r = calculateDamage(battle(swampert(), metagross()), "MOVE_FISSURE");
  assert.deepEqual(r.rolls, [155]);
  assert.equal(r.hitChance, 0.29); // Random() % 100 + 1 < 30
  const high = battle({ ...swampert(), level: 60 }, metagross());
  assert.equal(calculateDamage(high, "MOVE_FISSURE").hitChance, 0.39);
  assert.equal(calculateDamage(battle(swampert(), { ...metagross(), ability: "ABILITY_STURDY" }), "MOVE_FISSURE").rolls.length, 0);
  assert.equal(calculateDamage(battle(swampert(), { ...metagross(), level: 51 }), "MOVE_FISSURE").rolls.length, 0);
  assert.equal(calculateDamage(battle({ ...swampert(), ability: "ABILITY_NO_GUARD" }, metagross()), "MOVE_FISSURE").hitChance, 1);
});

test("Counter and Metal Burst return the damage taken", () => {
  const b = battle(swampert(), metagross());
  assert.equal(calculateDamage(b, "MOVE_COUNTER").rolls.length, 0); // needs the damage taken
  assert.deepEqual(calculateDamage(b, "MOVE_COUNTER", { damageTaken: 61 }).rolls, [122]);
  assert.deepEqual(calculateDamage(b, "MOVE_METAL_BURST", { damageTaken: 61 }).rolls, [91]);
  assert.equal(calculateDamage(battle(swampert(), mon("SPECIES_GENGAR", "ABILITY_CURSED_BODY")), "MOVE_COUNTER", { damageTaken: 61 }).rolls.length, 0);
});

// ---------- Crits, category swap, Natural Gift, Fling, Beat Up, multi-hit ----------

test("crit chance: Gen 7 odds by stage", () => {
  const b = (atk: Partial<Battler>, def: Partial<Battler> = {}) => battle({ ...swampert(), ...atk }, { ...metagross(), ...def });
  assert.equal(calculateDamage(b({}), "MOVE_EARTHQUAKE").critChance, 1 / 24);
  assert.equal(calculateDamage(b({}), "MOVE_STONE_EDGE").critChance, 1 / 8);
  assert.equal(calculateDamage(b({ item: "ITEM_SCOPE_LENS" }), "MOVE_STONE_EDGE").critChance, 1 / 2);
  assert.equal(calculateDamage(b({ focusEnergy: true, item: "ITEM_SCOPE_LENS" }), "MOVE_STONE_EDGE").critChance, 1);
  assert.equal(calculateDamage(b({}, { ability: "ABILITY_SHELL_ARMOR" }), "MOVE_STONE_EDGE").critChance, 0);
  assert.equal(calculateDamage(b({ laserFocus: true }), "MOVE_EARTHQUAKE").critChance, 1);
});

test("Photon Geyser and Shell Side Arm turn physical on the higher stat", () => {
  const garchomp = { ...mon("SPECIES_GARCHOMP", "ABILITY_ROUGH_SKIN"), stats: calcStats("SPECIES_GARCHOMP", 50, IV31, EV0, "Adamant") };
  const g = calculateDamage(battle(garchomp, metagross()), "MOVE_PHOTON_GEYSER");
  assert.equal(g.attack, 165); // Attack, not SpA 90
  const k = calculateDamage(battle(mon("SPECIES_KYOGRE", "ABILITY_DRIZZLE"), metagross()), "MOVE_PHOTON_GEYSER");
  assert.equal(k.attack, 170); // SpA
  // Shell Side Arm compares the damage each would do against the target's Def and SpD (Snorlax: 85 / 130).
  const snorlax = mon("SPECIES_SNORLAX", "ABILITY_IMMUNITY");
  const kyogre = mon("SPECIES_KYOGRE", "ABILITY_DRIZZLE"); // Atk 120, SpA 170
  assert.equal(calculateDamage(battle(garchomp, snorlax), "MOVE_SHELL_SIDE_ARM").attack, 165);
  // 22*90*120/85 = 2795 → 55 physical, 22*90*170/130 = 2589 → 51 special: Kyogre goes physical here...
  assert.equal(calculateDamage(battle(kyogre, snorlax), "MOVE_SHELL_SIDE_ARM").attack, 120);
  // ...but not into Swampert (110 / 110): 43 physical vs 61 special.
  assert.equal(calculateDamage(battle(kyogre, swampert()), "MOVE_SHELL_SIDE_ARM").attack, 170);
});

test("Natural Gift takes type and power from the berry; Fling hits with power 1", () => {
  const ng = calculateDamage(battle({ ...swampert(), item: "ITEM_ORAN_BERRY" }, metagross()), "MOVE_NATURAL_GIFT");
  assert.equal(ng.moveType, "Poison");
  assert.equal(ng.effectiveness, 0); // Steel is immune to Poison
  const ng2 = calculateDamage(battle({ ...swampert(), item: "ITEM_SITRUS_BERRY" }, mon("SPECIES_SNORLAX", "ABILITY_THICK_FAT")), "MOVE_NATURAL_GIFT");
  assert.equal(ng2.moveType, "Psychic");
  assert.equal(ng2.basePower, 80);
  assert.equal(calculateDamage(battle(swampert(), metagross()), "MOVE_NATURAL_GIFT").rolls.length, 0);
  assert.equal(calculateDamage(battle({ ...swampert(), item: "ITEM_SCOPE_LENS" }, metagross()), "MOVE_FLING").basePower, 1);
  assert.equal(calculateDamage(battle(swampert(), metagross()), "MOVE_FLING").rolls.length, 0);
});

test("Beat Up: one hit per party member, power baseAttack / 10 + 5", () => {
  const b = battle(swampert(), mon("SPECIES_SNORLAX", "ABILITY_THICK_FAT"));
  const one = calculateDamage(b, "MOVE_BEAT_UP");
  assert.equal(one.basePower, 16); // Swampert 110 → 16
  const two = calculateDamage(b, "MOVE_BEAT_UP", { beatUpParty: ["SPECIES_SWAMPERT", "SPECIES_METAGROSS"] });
  assert.equal(two.basePower, 34); // + Metagross 135 → 18
  const meta = calculateDamage(b, "MOVE_BEAT_UP", { beatUpPower: 18 });
  assert.equal(two.rolls[15], one.rolls[15] + meta.rolls[15]);
});

test("multi-hit odds follow the code, not its comment", () => {
  const r = calculateDamage(battle(mon("SPECIES_BRELOOM", "ABILITY_EFFECT_SPORE"), metagross()), "MOVE_BULLET_SEED");
  assert.deepEqual(r.hits?.map((h) => h.count), [2, 3, 4, 5]);
  assert.deepEqual(r.hits?.map((h) => h.chance), [1 / 6, 1 / 3, 1 / 4, 1 / 4]);
  const sl = calculateDamage(battle(mon("SPECIES_BRELOOM", "ABILITY_SKILL_LINK"), metagross()), "MOVE_BULLET_SEED");
  assert.deepEqual(sl.hits, [{ count: 5, chance: 1 }]);
  assert.deepEqual(calculateDamage(battle(swampert(), metagross()), "MOVE_DOUBLE_KICK").hits, [{ count: 2, chance: 1 }]);
});

test("Triple Kick: 3 hits of power 40, 60, 80 in Inclement, added up; a chosen count of 1-2; later hits re-check accuracy", () => {
  const b = battle(mon("SPECIES_HITMONTOP", "ABILITY_INTIMIDATE"), metagross());
  const r = calculateDamage(b, "MOVE_TRIPLE_KICK");
  assert.deepEqual(r.tripleKick?.powers, [40, 60, 80]);
  const one = calculateDamage(b, "MOVE_TRIPLE_KICK", { tripleKickPower: 20 });
  const two = calculateDamage(b, "MOVE_TRIPLE_KICK", { tripleKickPower: 40 });
  const three = calculateDamage(b, "MOVE_TRIPLE_KICK", { tripleKickPower: 60 });
  assert.equal(r.rolls[15], one.rolls[15] + two.rolls[15] + three.rolls[15]);
  assert.deepEqual(calculateDamage(b, "MOVE_TRIPLE_KICK", { hitCount: 1 }).rolls, one.rolls);
  const [p1, p2, p3] = r.tripleKick!.odds;
  assert.ok(Math.abs(p1 - 0.1) < 1e-9 && Math.abs(p2 - 0.09) < 1e-9 && Math.abs(p3 - 0.81) < 1e-9);
  const sl = calculateDamage(battle(mon("SPECIES_HITMONTOP", "ABILITY_SKILL_LINK"), metagross()), "MOVE_TRIPLE_KICK");
  assert.equal(sl.tripleKick?.sure, true);
});

test("multi-hit: a chosen hit count replaces the odds; Skill Link stays at 5; fixed-hit moves ignore it", () => {
  const b = battle(mon("SPECIES_BRELOOM", "ABILITY_EFFECT_SPORE"), metagross());
  assert.deepEqual(calculateDamage(b, "MOVE_BULLET_SEED", { hitCount: 3 }).hits, [{ count: 3, chance: 1 }]);
  const sl = battle(mon("SPECIES_BRELOOM", "ABILITY_SKILL_LINK"), metagross());
  assert.deepEqual(calculateDamage(sl, "MOVE_BULLET_SEED", { hitCount: 2 }).hits, [{ count: 5, chance: 1 }]);
  assert.deepEqual(calculateDamage(battle(swampert(), metagross()), "MOVE_DOUBLE_KICK", { hitCount: 4 }).hits, [{ count: 2, chance: 1 }]);
});

// ---------- Doubles: partner abilities ----------

test("doubles: Friend Guard, Battery, Plus/Minus need doubles and a live ally", () => {
  const ally = (ability: string) => mon("SPECIES_PIKACHU", ability);
  const b = battle(swampert(), metagross(), { doubles: true });
  // Waterfall: 22*80*130/150 → 32; STAB 1.5 → 48; Friend Guard 0.75 → 6144*0.75 = 4608 → 36
  assert.equal(maxRoll(b, "MOVE_WATERFALL"), 48);
  assert.equal(maxRoll({ ...b, defenderAlly: ally("ABILITY_FRIEND_GUARD") }, "MOVE_WATERFALL"), 36);
  assert.equal(maxRoll({ ...b, field: calm, defenderAlly: ally("ABILITY_FRIEND_GUARD") }, "MOVE_WATERFALL"), 48); // singles
  assert.equal(maxRoll({ ...b, defenderAlly: { ...ally("ABILITY_FRIEND_GUARD"), hp: 0 } }, "MOVE_WATERFALL"), 48); // fainted
  // Battery: 90 * 1.3 = 117 for special moves only
  assert.equal(calculateDamage({ ...b, attackerAlly: ally("ABILITY_BATTERY") }, "MOVE_SURF").basePower, 117);
  assert.equal(calculateDamage({ ...b, attackerAlly: ally("ABILITY_BATTERY") }, "MOVE_WATERFALL").basePower, 80);
  // Plus with a Minus ally: 1.5x, physical moves too (no category check in the source): 130 → 195
  const plus = battle({ ...swampert(), ability: "ABILITY_PLUS" }, metagross(), { doubles: true });
  assert.equal(calculateDamage({ ...plus, attackerAlly: ally("ABILITY_MINUS") }, "MOVE_WATERFALL").attack, 195);
});

test("Neutralizing Gas turns off other abilities", () => {
  const lanturn = mon("SPECIES_LANTURN", "ABILITY_VOLT_ABSORB");
  assert.equal(calculateDamage(battle(swampert(), lanturn), "MOVE_THUNDERBOLT").rolls.length, 0);
  const weezing = mon("SPECIES_WEEZING_GALARIAN", "ABILITY_NEUTRALIZING_GAS");
  assert.ok(calculateDamage(battle(weezing, lanturn), "MOVE_THUNDERBOLT").rolls.length > 0);
});

// ---------- KO summary ----------

test("KO summary: Sturdy and Focus Sash at full HP, Disguise", () => {
  const kyogre = mon("SPECIES_KYOGRE", "ABILITY_DRIZZLE");
  const weak = { ...mon("SPECIES_SHEDINJA", "ABILITY_SHIELD_DUST") };
  const ko = (d: Battler) => koSummary(calculateDamage(battle(kyogre, d), "MOVE_SURF"), d)!;
  assert.equal(ko(weak).text, "guaranteed OHKO");
  const sturdy = { ...mon("SPECIES_GEODUDE", "ABILITY_STURDY") };
  assert.equal(ko(sturdy).best, 2);
  assert.match(ko(sturdy).text, /Sturdy leaves it at 1 HP/);
  assert.equal(ko({ ...sturdy, hp: sturdy.hp - 1 }).text, "guaranteed OHKO"); // not at full HP
  assert.match(ko({ ...mon("SPECIES_GEODUDE", "ABILITY_ROCK_HEAD"), item: "ITEM_FOCUS_SASH" }).text, /Focus Sash/);
  const mimikyu = mon("SPECIES_MIMIKYU", "ABILITY_DISGUISE");
  assert.match(ko(mimikyu).text, /Disguise takes the first hit/);
  assert.equal(ko(mimikyu).firstUseKo, 0);
});

test("Judgment / Multi-Attack take the plate's / memory's type", () => {
  const b = (species: string, item: string | null) => {
    const stats = calcStats(species, 50, IV31, EV0, "Hardy");
    return { species, level: 50, stats, hp: stats.hp, ability: "ABILITY_NONE", item, status: "none" as const };
  };
  const field = { weather: "none" as const, weatherSource: "move" as const, terrain: "none" as const };
  const j = calculateDamage({ attacker: b("SPECIES_ARCEUS", "ITEM_SPLASH_PLATE"), defender: b("SPECIES_CHARIZARD", null), field, attackerSide: {}, defenderSide: {} }, "MOVE_JUDGMENT");
  assert.equal(j.moveType, "Water");
  const m = calculateDamage({ attacker: b("SPECIES_SILVALLY", "ITEM_FIRE_MEMORY"), defender: b("SPECIES_SCIZOR", null), field, attackerSide: {}, defenderSide: {} }, "MOVE_MULTI_ATTACK");
  assert.equal(m.moveType, "Fire");
});

// ---------- Entry hazards (switch-in effects, battle_script_commands.c) ----------

test("entry hazards: Spikes layers, Stealth Rock by type, Flying / Levitate / Boots / Magic Guard", async () => {
  const { entryHazardDamage } = await import("./hazards.ts");
  const f = { weather: "none", weatherSource: "move", terrain: "none" } as const;
  const mon = (species: string, hp: number, extra: Partial<Battler> = {}): Battler =>
    ({ species, level: 50, stats: { hp, atk: 1, def: 1, spa: 1, spd: 1, spe: 1 }, hp, ability: "ABILITY_NONE", item: null, status: "none", ...extra });
  const sr = { stealthRock: true };
  // Charizard (Fire/Flying, 4x Rock): 1/2. Steelix (Steel/Ground, 1/4x): 1/32, at least 1.
  assert.equal(entryHazardDamage(mon("SPECIES_CHARIZARD", 160), sr, f).damage, 80);
  assert.equal(entryHazardDamage(mon("SPECIES_STEELIX", 20), sr, f).damage, 1);
  // Spikes 1/2/3 layers: 1/8, 1/6, 1/4. Flying and Levitate are not hit, unless Gravity grounds them.
  assert.deepEqual([1, 2, 3].map((n) => entryHazardDamage(mon("SPECIES_SWAMPERT", 240), { spikes: n }, f).damage), [30, 40, 60]);
  assert.equal(entryHazardDamage(mon("SPECIES_CHARIZARD", 160), { spikes: 3 }, f).damage, 0);
  assert.equal(entryHazardDamage(mon("SPECIES_SWAMPERT", 240, { ability: "ABILITY_LEVITATE" }), { spikes: 1 }, f).damage, 0);
  assert.equal(entryHazardDamage(mon("SPECIES_CHARIZARD", 160), { spikes: 1 }, { ...f, gravity: true }).damage, 20);
  // Magic Guard and Heavy-Duty Boots block both.
  assert.equal(entryHazardDamage(mon("SPECIES_SWAMPERT", 240, { ability: "ABILITY_MAGIC_GUARD" }), { spikes: 3, ...sr }, f).damage, 0);
  assert.equal(entryHazardDamage(mon("SPECIES_SWAMPERT", 240, { item: "ITEM_HEAVY_DUTY_BOOTS" }), { spikes: 3, ...sr }, f).damage, 0);
});

// ---------- End-of-turn damage (DoBattlerEndTurnEffects, Cmd_weatherdamage) ----------

test("end of turn: weather, status, items, abilities, Magic Guard, Cloud Nine", async () => {
  const { endOfTurn } = await import("./residual.ts");
  const f = (extra: Partial<Field> = {}): Field => ({ weather: "none", weatherSource: "move", terrain: "none", ...extra });
  const m = (species: string, extra: Partial<Battler> = {}): Battler =>
    ({ species, level: 50, stats: { hp: 160, atk: 1, def: 1, spa: 1, spd: 1, spe: 1 }, hp: 160, ability: "ABILITY_NONE", item: null, status: "none", ...extra });
  const steps = (b: Battler, field: Field, turn = 1, others: Battler[] = []) => endOfTurn(b, field, others).steps(turn);
  // Sand: 1/16, not Rock/Ground/Steel types or Overcoat. Hail: Ice Body heals instead.
  assert.deepEqual(steps(m("SPECIES_PIKACHU"), f({ weather: "sand" })), [10]);
  assert.deepEqual(steps(m("SPECIES_STEELIX"), f({ weather: "sand" })), []);
  assert.deepEqual(steps(m("SPECIES_PIKACHU", { ability: "ABILITY_OVERCOAT" }), f({ weather: "sand" })), []);
  assert.deepEqual(steps(m("SPECIES_PIKACHU", { ability: "ABILITY_ICE_BODY" }), f({ weather: "hail" })), [-10]);
  // Cloud Nine anywhere on the field stops weather damage.
  assert.deepEqual(steps(m("SPECIES_PIKACHU"), f({ weather: "sand" }), 1, [m("SPECIES_GOLDUCK", { ability: "ABILITY_CLOUD_NINE" })]), []);
  // Leftovers then burn (1/16, Heatproof halves it); bad poison grows: 1/16, 2/16, ...
  assert.deepEqual(steps(m("SPECIES_PIKACHU", { item: "ITEM_LEFTOVERS", status: "brn" }), f()), [-10, 10]);
  assert.deepEqual(steps(m("SPECIES_PIKACHU", { status: "brn", ability: "ABILITY_HEATPROOF" }), f()), [5]);
  assert.deepEqual([1, 2, 3].map((t) => steps(m("SPECIES_PIKACHU", { status: "tox" }), f(), t)[0]), [10, 20, 30]);
  // Magic Guard: no weather, status or Leech Seed damage. Poison Heal: heals 1/8 instead.
  assert.deepEqual(steps(m("SPECIES_CLEFABLE", { ability: "ABILITY_MAGIC_GUARD", status: "psn", leechSeeded: true }), f({ weather: "sand" })), []);
  assert.deepEqual(steps(m("SPECIES_BRELOOM", { ability: "ABILITY_POISON_HEAL", status: "tox" }), f()), [-20]);
  // Black Sludge hurts non-Poison types 1/8; Grassy Terrain heals grounded ones.
  assert.deepEqual(steps(m("SPECIES_PIKACHU", { item: "ITEM_BLACK_SLUDGE" }), f({ terrain: "grassy" })), [-10, 20]);
});

test("KO summary with end-of-turn damage: sand turns a 2HKO into an OHKO, Leftovers can stop one", async () => {
  const { endOfTurn } = await import("./residual.ts");
  const d = { ...mon("SPECIES_PIKACHU", "ABILITY_STATIC"), hp: 100, stats: { ...mon("SPECIES_PIKACHU", "ABILITY_STATIC").stats, hp: 160 } };
  const r = { rolls: Array.from({ length: 16 }, (_, i) => 92 + i), moveType: "Normal", effectiveness: 1, critChance: 0 } as unknown as Parameters<typeof koSummary>[0];
  const sand = endOfTurn(d, { weather: "sand", weatherSource: "move", terrain: "none" }, []);
  // 92..107 vs 100 HP: 8/16 rolls KO outright, the rest leave <= 8 HP and sand does 10.
  assert.equal(koSummary(r, d, sand)!.text, "guaranteed OHKO after sandstorm damage");
  const lefties = endOfTurn({ ...d, item: "ITEM_LEFTOVERS" }, { weather: "none", weatherSource: "move", terrain: "none" }, []);
  assert.equal(koSummary(r, { ...d, item: "ITEM_LEFTOVERS" }, lefties)!.text, "50% to OHKO, else 2HKO after Leftovers recovery");
});

test("end of turn: Leech Seed heals the seeder (Big Root ×1.5), Liquid Ooze hurts; Ingrain and Aqua Ring heal 1/16", async () => {
  const { endOfTurn } = await import("./residual.ts");
  const f: Field = { weather: "none", weatherSource: "move", terrain: "none" };
  const b: Battler = { species: "SPECIES_VENUSAUR", level: 50, stats: { hp: 160, atk: 1, def: 1, spa: 1, spd: 1, spe: 1 }, hp: 100, ability: "ABILITY_NONE", item: null, status: "none" };
  assert.deepEqual(endOfTurn({ ...b, leechFrom: { hp: 20, liquidOoze: false } }, f, []).steps(1), [-20]);
  assert.deepEqual(endOfTurn({ ...b, item: "ITEM_BIG_ROOT", leechFrom: { hp: 20, liquidOoze: false } }, f, []).steps(1), [-30]);
  assert.deepEqual(endOfTurn({ ...b, leechFrom: { hp: 20, liquidOoze: true } }, f, []).steps(1), [20]);
  assert.deepEqual(endOfTurn({ ...b, rooted: true, aquaRing: true }, f, []).steps(1), [-10, -10]);
});

// ---------- Inverse battles (sInverseTypeEffectivenessTable, B_FLAG_INVERSE_BATTLE) ----------

test("inverse battle: the chart turns around, immunities become weaknesses, Ground still misses fliers", async () => {
  const { entryHazardDamage } = await import("./hazards.ts");
  const eff = (atk: Battler, def: Battler, move: string, inverse: boolean) => calculateDamage(battle(atk, def, { inverse }), move).effectiveness;
  const charizard = mon("SPECIES_CHARIZARD", "ABILITY_BLAZE"), blastoise = mon("SPECIES_BLASTOISE", "ABILITY_TORRENT");
  // Fire on Water: 0.5x normally, 2x inverse; Water on Fire/Flying the other way round.
  assert.equal(eff(charizard, blastoise, "MOVE_FLAMETHROWER", false), 0.5);
  assert.equal(eff(charizard, blastoise, "MOVE_FLAMETHROWER", true), 2);
  assert.equal(eff(blastoise, charizard, "MOVE_SURF", true), 0.5);
  // Normal on Ghost: immune normally, 2x inverse.
  const gengar = mon("SPECIES_GENGAR", "ABILITY_CURSED_BODY");
  assert.equal(eff(mon("SPECIES_TAUROS", "ABILITY_INTIMIDATE"), gengar, "MOVE_BODY_SLAM", false), 0);
  assert.equal(eff(mon("SPECIES_TAUROS", "ABILITY_INTIMIDATE"), gengar, "MOVE_BODY_SLAM", true), 2);
  // Ground on a Flying type: the IsBattlerGrounded check is outside the chart, so still no effect.
  assert.equal(eff(mon("SPECIES_GARCHOMP", "ABILITY_ROUGH_SKIN"), charizard, "MOVE_EARTHQUAKE", true), 0);
  // Stealth Rock reads the inverse chart too: Charizard takes 1/32 instead of 1/2.
  const f = { ...calm, inverse: true };
  assert.equal(entryHazardDamage({ ...charizard, stats: { ...charizard.stats, hp: 160 }, hp: 160 }, { stealthRock: true }, f).damage, 5);
});
