import { test } from "node:test";
import assert from "node:assert/strict";
import { areas, trainerSpot } from "./data/inclement.ts";

const order = (name: string) => areas.find((a) => a.name === name)!.spots.map((s) => s[0].replace("TRAINER_", ""));

test("walking order: Magma Hideout from Jagged Pass to Maxie; grunt 1's corner comes from 2F", () => {
  const o = order("Magma Hideout");
  assert.equal(o.length, 19);
  assert.deepEqual(o.slice(0, 3), ["GRUNT_MAGMA_HIDEOUT_2", "GRUNT_MAGMA_HIDEOUT_3", "GRUNT_MAGMA_HIDEOUT_14"]);
  assert.equal(o.at(-1), "MAXIE_MAGMA_HIDEOUT");
  assert.ok(o.indexOf("GRUNT_MAGMA_HIDEOUT_1") > o.indexOf("GRUNT_MAGMA_HIDEOUT_15"));
});

test("walking order: gym leaders last, rematch teams and the Battle Frontier left out", () => {
  assert.equal(order("Rustboro City Gym").at(-1), "ROXANNE_1");
  assert.equal(order("Sootopolis City Gym").at(-1), "JUAN_1");
  assert.deepEqual(order("Pokémon League"), ["SIDNEY", "PHOEBE", "GLACIA", "DRAKE", "WALLACE"]);
  assert.equal(trainerSpot.TRAINER_ROXANNE_2, undefined);
  assert.ok(!areas.some((a) => a.name.startsWith("Battle")));
  // Each trainer once per area (Lavaridge Gym's sand trainers have objects on both floors).
  for (const a of areas) assert.equal(new Set(a.spots.flat()).size, a.spots.flat().length, a.name);
});

test("one spot per battle: rival versions together, back-to-back battles apart, rematches left out", () => {
  const spots = (name: string) => areas.find((a) => a.name === name)!.spots;
  const route103 = spots("Route 103");
  assert.equal(route103[0].length, 6); // May / Brendan × your starter
  assert.ok(!route103.flat().some((t) => t.includes("LILYCOVE"))); // the Lilycove team met again later
  assert.deepEqual(spots("Slateport City Oceanic Museum").map((s) => s[0]),
    ["TRAINER_GRUNT_MUSEUM_1", "TRAINER_GRUNT_MUSEUM_2", "TRAINER_ARCHIE_SLATEPORT"]);
  const r111 = spots("Route 111").map((s) => s.join("+"));
  for (const t of ["VICTOR", "VICTORIA", "VIVI", "VICKY"]) assert.ok(r111.includes("TRAINER_" + t), t);
});
