import { test } from "node:test";
import assert from "node:assert/strict";
import { trainers } from "../data/inclement.ts";
import { calcStats } from "../engine/stats.ts";
import { predictTurn } from "./main.ts";
import { Rng } from "./rng.ts";
import { buildState, type Scenario, type ScenarioMon } from "./scenario.ts";
import { toS8 } from "./state.ts";

const IV = { hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 31 };
const EV = { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 };
const mon = (species: string, level: number, ability: string, moves: string[], hpPercent = 100): ScenarioMon => {
  const hp = calcStats(species, level, IV, EV, "Hardy").hp;
  return { species, level, nature: "Hardy", ivs: IV, evs: EV, ability, item: null, moves, hp: Math.max(1, Math.floor((hp * hpPercent) / 100)), status: "none" };
};
const trainerParty = (id: string, level: number): ScenarioMon[] =>
  trainers[id].party.map((m) => {
    const lv = level + (m.levelOffset ?? 0);
    return { species: m.species, level: lv, nature: m.nature ?? "Hardy", ivs: m.ivs, evs: m.evs, ability: m.ability, item: m.item ?? null, moves: m.moves, hp: calcStats(m.species, lv, m.ivs, m.evs, m.nature ?? "Hardy").hp, status: "none" };
  });
const scenario = (player: ScenarioMon, trainer: string, level: number, active = 0): Scenario => ({
  doubles: false,
  player: { party: [player], active: [0], side: {} },
  enemy: { party: trainerParty(trainer, level), active: [active], side: {}, trainer },
  weather: "none", weatherSource: "move", terrain: "none",
  knowledge: [{ abilityKnown: false, itemKnown: false, seenMoves: [] }],
});

test("exact odds: Rng.enumerate covers every outcome once", () => {
  const r = Rng.enumerate((rng) => (rng.below(100, 30) ? rng.mod(3) : -1));
  assert.equal(r.exact, true);
  const sum = r.outcomes.reduce((t, o) => t + o.p, 0);
  assert.ok(Math.abs(sum - 1) < 1e-12);
});

test("scores are s8: they wrap past 127", () => {
  assert.equal(toS8(128), -128);
  assert.equal(toS8(-129), 127);
  assert.equal(toS8(100), 100);
});

// The page stops counting exactly after a time limit and samples instead; tests must not depend on machine speed.
const NO_TIME_LIMIT = { exactMs: Infinity };

test("Roxanne's Aron vs Marshtomp: picks a move, odds sum to 1, exact", () => {
  const sc = scenario(mon("SPECIES_MARSHTOMP", 16, "ABILITY_TORRENT", ["MOVE_WATER_GUN", "MOVE_MUD_SHOT", "MOVE_TACKLE", "MOVE_GROWL"]), "TRAINER_ROXANNE_1", 16);
  const r = predictTurn(() => buildState(sc), 1, NO_TIME_LIMIT);
  assert.equal(r.method, "exact");
  const sum = r.choices.reduce((t, c) => t + c.p, 0);
  assert.ok(Math.abs(sum - 1) < 1e-9);
  assert.ok(r.choices.every((c) => c.choice.kind === "move"));
  // Rock Tomb does the most damage and gets the "KOs or hits hardest" bonuses; Rest scores 90.
  assert.equal(r.choices[0].choice.kind === "move" && r.choices[0].choice.move, "MOVE_ROCK_TOMB");
});

test("the same scenario gives the same odds twice (state is rebuilt per run)", () => {
  const sc = scenario(mon("SPECIES_SWAMPERT", 50, "ABILITY_TORRENT", ["MOVE_EARTHQUAKE", "MOVE_SURF", "MOVE_ICE_BEAM"]), "TRAINER_ROXANNE_1", 15);
  const a = predictTurn(() => buildState(sc), 1, NO_TIME_LIMIT);
  const b = predictTurn(() => buildState(sc), 1, NO_TIME_LIMIT);
  assert.deepEqual(a.choices, b.choices);
});

test("trainer items: no Inclement trainer carries any", () => {
  const withItems = Object.values(trainers).filter((t) => (t.items ?? []).some((i) => i && i !== "ITEM_NONE"));
  assert.equal(withItems.length, 0);
});

test("trainer items: a (made-up) Hyper Potion is used at low HP", () => {
  const sc = scenario(mon("SPECIES_SWAMPERT", 50, "ABILITY_TORRENT", ["MOVE_EARTHQUAKE", "MOVE_SURF"]), "TRAINER_ROXANNE_1", 15);
  sc.enemy.party[0].hp = 1;
  const r = predictTurn(() => {
    const s = buildState(sc);
    s.history.trainerItems = ["ITEM_HYPER_POTION"];
    s.history.itemsNo = 1;
    return s;
  }, 1);
  assert.ok(r.choices.some((c) => c.choice.kind === "item" && c.choice.item === "ITEM_HYPER_POTION"), JSON.stringify(r.choices));
});

test("after a faint: the AI names a replacement from the rest of the party", async () => {
  const { predictReplacement } = await import("./main.ts");
  const sc = scenario(mon("SPECIES_SWAMPERT", 50, "ABILITY_TORRENT", ["MOVE_EARTHQUAKE", "MOVE_SURF"]), "TRAINER_WATTSON_4", 50, 2);
  const r = predictReplacement(() => buildState(sc), 1, NO_TIME_LIMIT);
  assert.ok(r.length >= 1);
  assert.ok(r.every((x) => x.partyIndex !== 2 && x.partyIndex < trainers.TRAINER_WATTSON_4.party.length));
  assert.ok(Math.abs(r.reduce((t, x) => t + x.p, 0) - 1) < 1e-9);
  // Last one standing: nobody comes in.
  const last = scenario(mon("SPECIES_SWAMPERT", 50, "ABILITY_TORRENT", ["MOVE_SURF"]), "TRAINER_WATTSON_4", 50, 0);
  last.enemy.party.forEach((m, i) => i !== 0 && (m.hp = 0));
  assert.deepEqual(predictReplacement(() => buildState(last), 1, NO_TIME_LIMIT), []);
});

test("Encore: an Encored AI Pokémon only uses the move it is locked into", () => {
  const sc = scenario(mon("SPECIES_MARSHTOMP", 15, "ABILITY_TORRENT", ["MOVE_WATER_GUN", "MOVE_MUD_SHOT"]), "TRAINER_ROXANNE_1", 15);
  const ai = sc.enemy.party[sc.enemy.active[0]];
  const locked = ai.moves[0]; // Rock Tomb (locked into Rest at full HP, it always switches out instead)
  const r = predictTurn(() => buildState({ ...sc, encored: ["", locked, "", ""] }), 1, NO_TIME_LIMIT);
  const picked = r.choices.filter((c) => c.choice.kind === "move" && c.p > 0);
  assert.ok(picked.length > 0);
  // It may also switch out (Encored: 50%), but never picks another move.
  for (const c of picked) assert.equal(c.choice.kind === "move" && c.choice.move, locked);
});

test("two-trainer battle: each trainer only sends in its own Pokémon (party slots 0-2 and 3-5)", async () => {
  const { predictReplacement } = await import("./main.ts");
  const p = mon("SPECIES_SWAMPERT", 40, "ABILITY_TORRENT", ["MOVE_EARTHQUAKE", "MOVE_SURF"]);
  const a = trainerParty("TRAINER_EDWARDO", 40).slice(0, 3), b = trainerParty("TRAINER_FLINT", 40).slice(0, 3);
  const sc: Scenario = {
    doubles: true,
    player: { party: [p, { ...p }], active: [0, 1], side: {} },
    enemy: { party: [...a, ...b], active: [0, 3], side: {}, trainer: "TRAINER_EDWARDO", trainerB: "TRAINER_FLINT" },
    weather: "none", weatherSource: "move", terrain: "none",
    knowledge: [{ abilityKnown: false, itemKnown: false, seenMoves: [] }, { abilityKnown: false, itemKnown: false, seenMoves: [] }],
  };
  const forA = predictReplacement(() => buildState(sc), 1, NO_TIME_LIMIT);
  const forB = predictReplacement(() => buildState(sc), 3, NO_TIME_LIMIT);
  assert.ok(forA.length && forA.every((x) => x.partyIndex >= 1 && x.partyIndex <= 2), JSON.stringify(forA));
  assert.ok(forB.length && forB.every((x) => x.partyIndex >= 4 && x.partyIndex <= 5), JSON.stringify(forB));
  // And the turn prediction runs with both trainers' flags.
  const r = predictTurn(() => buildState(sc), 3, NO_TIME_LIMIT);
  assert.ok(Math.abs(r.choices.reduce((t, c) => t + c.p, 0) - 1) < 1e-6);
});

test("inverse battle: the AI's type checks use the inverse chart", async () => {
  const { GetTypeModifier } = await import("./bridge.ts");
  const { setState } = await import("./state.ts");
  const sc = scenario(mon("SPECIES_BLASTOISE", 50, "ABILITY_TORRENT", ["MOVE_SURF"]), "TRAINER_ROXANNE_1", 50);
  setState(buildState(sc));
  assert.equal(GetTypeModifier("Fire", "Water"), 2048);
  setState(buildState({ ...sc, inverse: true }));
  assert.equal(GetTypeModifier("Fire", "Water"), 8192);
  assert.equal(GetTypeModifier("Normal", "Ghost"), 8192);
});

test("absorber switch: reads the move that landed on the AI's Pokémon and who used it", () => {
  const swampert = mon("SPECIES_SWAMPERT", 50, "ABILITY_TORRENT", ["MOVE_SURF", "MOVE_EARTHQUAKE"]);
  const base = scenario(swampert, "TRAINER_FRANKLIN", 45);
  const toVaporeon = (sc: Scenario) => predictTurn(() => buildState(sc), 1, NO_TIME_LIMIT).choices
    .filter((c) => c.choice.kind === "switch" && c.choice.partyIndex === 1).reduce((t, c) => t + c.p, 0);
  // Nothing landed on Walrein yet: no reason to bring in Vaporeon.
  assert.equal(toVaporeon({ ...base, lastMoves: ["MOVE_SURF", "MOVE_NONE", "MOVE_NONE", "MOVE_NONE"] }), 0);
  // Surf landed on Walrein: Vaporeon (Water Absorb) comes in on the coin flip.
  const hit = toVaporeon({ ...base, lastMoves: ["MOVE_SURF", "MOVE_NONE", "MOVE_NONE", "MOVE_NONE"],
    lastLanded: ["MOVE_NONE", "MOVE_SURF", "MOVE_NONE", "MOVE_NONE"], lastHitBy: [0xff, 0, 0xff, 0xff] });
  assert.ok(hit > 0.3 && hit < 0.7, `p=${hit}`);
});

test("Disable / Cursed Body: the AI never picks its disabled move", () => {
  const sc = scenario(mon("SPECIES_MARSHTOMP", 16, "ABILITY_TORRENT", ["MOVE_WATER_GUN", "MOVE_MUD_SHOT", "MOVE_TACKLE", "MOVE_GROWL"]), "TRAINER_ROXANNE_1", 16);
  const r = predictTurn(() => buildState({ ...sc, disabled: ["", "MOVE_ROCK_TOMB", "", ""] }), 1, NO_TIME_LIMIT);
  assert.ok(r.choices.length > 0);
  assert.ok(r.choices.every((c) => !(c.choice.kind === "move" && c.choice.move === "MOVE_ROCK_TOMB")));
});
