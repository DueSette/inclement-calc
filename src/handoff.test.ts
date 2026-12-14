import { test } from "node:test";
import assert from "node:assert/strict";
import { species, moves, items } from "./data/inclement.ts";
import { decodeHandoff, encodeHandoff, handoffFromHash, type Handoff } from "./handoff.ts";

const id = (table: Record<string, { id?: number }>, k: string) => table[k].id!;

const sample: Handoff = {
  v: 1, source: "NuzDiary", game: "inclement-emerald", run: "Test run ✨",
  mons: [
    { pid: 111, species: id(species, "SPECIES_KINGDRA"), nickname: "Splash", level: 40, nature: "Modest", abilityNum: 1,
      item: id(items, "ITEM_LEFTOVERS"), moves: [id(moves, "MOVE_SURF"), id(moves, "MOVE_DRAGON_PULSE")],
      ivs: { atk: 0 }, evs: { spa: 252, spe: 252 }, state: "party" },
    { pid: 222, species: id(species, "SPECIES_ROTOM_WASH"), level: 30, nature: 3, state: "dead" },
    { species: 9999, level: 5 },
  ],
};

test("NuzDiary hand-off: survives the URL fragment, decodes Inclement's numbers", () => {
  const h = handoffFromHash("#nuzdiary=" + encodeHandoff(sample))!;
  assert.equal(h.run, "Test run ✨");
  const d = decodeHandoff(h);
  assert.equal(d.mons.length, 2);
  const [k, rotom] = d.mons;
  assert.equal(k.mon.species, "SPECIES_KINGDRA");
  assert.equal(k.mon.ability, "ABILITY_SNIPER"); // slot 1
  assert.equal(k.mon.item, "ITEM_LEFTOVERS");
  assert.deepEqual(k.mon.moves, ["MOVE_SURF", "MOVE_DRAGON_PULSE", "", ""]);
  assert.deepEqual(k.mon.ivs, { hp: 31, atk: 0, def: 31, spa: 31, spd: 31, spe: 31 });
  assert.deepEqual(k.mon.evs, { hp: 0, atk: 0, def: 0, spa: 252, spd: 0, spe: 252 });
  assert.equal(k.pid, 111);
  assert.equal(rotom.mon.species, "SPECIES_ROTOM_WASH");
  assert.equal(rotom.mon.nature, "Adamant"); // 3 = Adamant
  assert.equal(rotom.state, "dead");
  assert.equal(d.errors.length, 1);
  assert.match(d.errors[0], /unknown species number 9999/);
});

test("NuzDiary hand-off: no fragment, other game", () => {
  assert.equal(handoffFromHash(""), null);
  assert.equal(handoffFromHash("#foo=1"), null);
  const d = decodeHandoff({ ...sample, game: "emerald", mons: [] });
  assert.match(d.errors[0], /for Inclement Emerald/);
});

test("NuzDiary hand-off: trainer, level and difficulty", async () => {
  const { matchTrainer } = await import("./handoff.ts");
  const d = decodeHandoff({ v: 1, mons: [], trainer: { name: "Leader Roxanne", location: "Rustboro City", species: ["Aron", "Tyrunt", "Nosepass"] }, playerLevel: 14, difficulty: "challenge" });
  assert.equal(d.trainer, "TRAINER_ROXANNE_1");
  assert.equal(d.playerLevel, 14);
  assert.equal(d.difficulty, "Challenge");
  // Rivals: the species pick the starter variant; Spenser: the location picks Fortree; & spelled with spaces.
  const may = (await import("./data/inclement.ts")).trainers.BRENDAN_TORCHIC_METEOR_FALLS.party.map((m) => ({ name: m.species.replace("SPECIES_", "").toLowerCase() }));
  assert.equal(matchTrainer({ name: "Brendan", location: "Meteor Falls", species: may }), "BRENDAN_TORCHIC_METEOR_FALLS");
  assert.equal(matchTrainer({ name: "Spenser", location: "Fortree City" }), "TRAINER_SPENSER_FORTREE");
  assert.equal(matchTrainer({ name: "Tate & Liza", double: true }), "TRAINER_TATE_AND_LIZA_1");
  const missing = decodeHandoff({ v: 1, mons: [], trainer: { name: "Nobody" } });
  assert.equal(missing.trainer, undefined);
  assert.equal(missing.trainerMissing, "Nobody");
});
