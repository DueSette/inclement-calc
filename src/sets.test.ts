import { test } from "node:test";
import assert from "node:assert/strict";
import { exportSet, parseSets } from "./sets.ts";

const paste = `Splash (Kingdra) (F) @ Leftovers
Ability: Swift Swim
Level: 40
Shiny: Yes
EVs: 252 SpA / 4 SpD / 252 Spe
Modest Nature
IVs: 0 Atk
- Surf
- Dragon Pulse
- Hidden Power [Electric]
- U-turn

Rotom-Wash @ Never-Melt Ice
Ability: Levitate
- Will-O-Wisp

Raichu-Alola
Ability: Surge Surfer
Level: 30
- Thunderbolt
- Hyper Beem`;

test("import: Showdown sets, nicknames, forms, shortened game names, errors", () => {
  const r = parseSets(paste);
  assert.equal(r.mons.length, 3);
  const [k, rotom, raichu] = r.mons;
  assert.equal(k.nickname, "Splash");
  assert.equal(k.species, "SPECIES_KINGDRA");
  assert.equal(k.item, "ITEM_LEFTOVERS");
  assert.equal(k.ability, "ABILITY_SWIFT_SWIM");
  assert.equal(k.level, 40);
  assert.equal(k.nature, "Modest");
  assert.deepEqual(k.evs, { hp: 0, atk: 0, def: 0, spa: 252, spd: 4, spe: 252 });
  assert.equal(k.ivs.atk, 0);
  assert.equal(k.ivs.spe, 31);
  assert.deepEqual(k.moves, ["MOVE_SURF", "MOVE_DRAGON_PULSE", "MOVE_HIDDEN_POWER", "MOVE_U_TURN"]);
  assert.equal(rotom.species, "SPECIES_ROTOM_WASH");
  assert.equal(rotom.item, "ITEM_NEVER_MELT_ICE"); // the game calls it "Never-MeltIce"
  assert.equal(rotom.level, 100);
  assert.equal(raichu.species, "SPECIES_RAICHU_ALOLAN");
  assert.equal(r.errors.length, 1);
  assert.match(r.errors[0], /^Set 3 .*unknown move "Hyper Beem"$/);
});

test("export then import gives the same Pokémon", () => {
  const [k] = parseSets(paste).mons;
  const again = parseSets(exportSet(k)).mons[0];
  assert.deepEqual(again, k);
});

test("import: unknown Pokémon skips the set", () => {
  const r = parseSets("Pikachuu @ Light Ball\n- Thunderbolt");
  assert.equal(r.mons.length, 0);
  assert.match(r.errors[0], /unknown Pokémon "Pikachuu"/);
});
