import { test } from "node:test";
import assert from "node:assert/strict";
import { moveEffects } from "./moveEffects.ts";
import type { Battler } from "./engine/battle.ts";

const mon = (ability: string) => ({ ability } as unknown as Battler);
const fx = (move: string, atk = "ABILITY_NONE", def = "ABILITY_NONE") =>
  moveEffects(move, mon(atk), mon(def)).map((f) => `${f.label}${f.self ? "(self)" : ""}${f.chance === null ? "" : ` ${f.chance}`}`);

test("move side effects: status, flinch, stat changes and their chances", () => {
  assert.deepEqual(fx("MOVE_FLAMETHROWER"), ["BRN 10"]);
  assert.deepEqual(fx("MOVE_IRON_HEAD"), ["flinch 30"]);
  assert.deepEqual(fx("MOVE_FIRE_FANG"), ["flinch 10", "BRN 10"]);
  assert.deepEqual(fx("MOVE_FLARE_BLITZ"), ["BRN 10"]);
  assert.deepEqual(fx("MOVE_SKY_ATTACK"), ["flinch 30"]);
  assert.deepEqual(fx("MOVE_CRUNCH"), ["Def▼ 20"]);
  assert.deepEqual(fx("MOVE_NUZZLE"), ["PAR"]);
  assert.deepEqual(fx("MOVE_CLOSE_COMBAT"), ["Def▼ SpD▼(self)"]);
  assert.deepEqual(fx("MOVE_POWER_UP_PUNCH"), ["Atk▲(self)"]);
  assert.deepEqual(fx("MOVE_EARTHQUAKE"), []);
  assert.deepEqual(fx("MOVE_SWORDS_DANCE"), []);
});

test("move side effects: Serene Grace, Pyromancy, Sheer Force, Shield Dust", () => {
  assert.deepEqual(fx("MOVE_IRON_HEAD", "ABILITY_SERENE_GRACE"), ["flinch 60"]);
  assert.deepEqual(fx("MOVE_FLAMETHROWER", "ABILITY_PYROMANCY"), ["BRN 50"]);
  assert.deepEqual(fx("MOVE_FLAMETHROWER", "ABILITY_SHEER_FORCE"), []);
  // Inclement: Sheer Force doesn't cancel effects on the user.
  assert.deepEqual(fx("MOVE_FLAME_CHARGE", "ABILITY_SHEER_FORCE"), ["Spe▲(self)"]);
  assert.deepEqual(fx("MOVE_IRON_HEAD", "ABILITY_NONE", "ABILITY_SHIELD_DUST"), []);
  assert.deepEqual(fx("MOVE_CRUNCH", "ABILITY_NONE", "ABILITY_SHIELD_DUST"), ["Def▼ 20"]);
  assert.deepEqual(fx("MOVE_IRON_HEAD", "ABILITY_MOLD_BREAKER", "ABILITY_SHIELD_DUST"), ["flinch 30"]);
});
