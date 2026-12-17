// HP lost or gained at the end of each turn, from Inclement's end-of-turn code (battle_util.c @ 93e9673:
// DoFieldEndTurnEffects, DoBattlerEndTurnEffects, AbilityBattleEffects(ABILITYEFFECT_ENDTURN), ItemBattleEffects;
// battle_script_commands.c: Cmd_weatherdamage, VARIOUS_CHECK_IF_GRASSY_TERRAIN_HEALS).
// Our own code: the rules are the game's, the code is not copied.
//
// Order in one turn: weather, Grassy Terrain (field effects), then for the Pokémon: its ability, its item,
// Leech Seed, poison, bad poison, burn, Curse. Each amount is a fraction of max HP, rounded down, at least 1.
// Heals only happen below max HP.
//
// Assumed: the weather and terrain last; bad poison was just inflicted (1/16, 2/16, ... from the next turn);
// no Heal Block, Nightmare or binding moves.
// Ingrain / Aqua Ring heal 1/16; Leech Seed's drained HP goes to the seeder. Big Root: ×1.5 (Inclement's buff, GetDrainedBigRootHp).

import { items, species as allSpecies } from "../data/inclement.ts";
import type { Battler, Field } from "./battle.ts";

export interface Residual {
  /** What changes its HP each turn, e.g. ["sandstorm damage", "Leftovers recovery"]. */
  parts: string[];
  /** HP changes at the end of turn `turn` (1 = the first turn), in order: positive = damage, negative = heal. */
  steps: (turn: number) => number[];
}

export function endOfTurn(b: Battler, field: Field, others: (Battler | undefined)[]): Residual {
  const maxHP = b.stats.hp;
  const frac = (n: number) => Math.max(1, Math.floor(maxHP / n));
  const ability = b.gastroAcid ? "ABILITY_NONE" : b.ability;
  const hold =
    b.embargo || field.magicRoom || ability === "ABILITY_KLUTZ"
      ? "HOLD_EFFECT_NONE"
      : (b.item && items[b.item]?.holdEffect) || "HOLD_EFFECT_NONE";
  const types = [...(b.types ?? allSpecies[b.species].types), b.type3].filter(Boolean) as string[];
  const isType = (t: string) => types.includes(t);
  const magicGuard = ability === "ABILITY_MAGIC_GUARD";
  const semiInvulnerable = !!(b.underground || b.underwater || b.onAir);
  // WEATHER_HAS_EFFECT: no Cloud Nine / Air Lock on the field.
  const weatherOn =
    field.weather !== "none" &&
    ![b, ...others].some((x) => x && x.hp > 0 && !x.gastroAcid && (x.ability === "ABILITY_CLOUD_NINE" || x.ability === "ABILITY_AIR_LOCK"));
  // IsBattlerWeatherAffected: Utility Umbrella shields from sun and rain.
  const inSun = weatherOn && field.weather === "sun" && hold !== "HOLD_EFFECT_UTILITY_UMBRELLA";
  const inRain = weatherOn && field.weather === "rain" && hold !== "HOLD_EFFECT_UTILITY_UMBRELLA";
  const grounded = (() => {
    if (hold === "HOLD_EFFECT_IRON_BALL" || field.gravity || b.rooted || b.smackedDown) return true;
    if (b.telekinesis || b.magnetRise || hold === "HOLD_EFFECT_AIR_BALLOON") return false;
    return ability !== "ABILITY_LEVITATE" && !isType("Flying");
  })();

  // Fixed amounts (same every turn), with their names.
  const fixed: { hp: number; name: string }[] = [];
  // Cmd_weatherdamage
  if (weatherOn && !magicGuard && !semiInvulnerable) {
    if (
      field.weather === "sand" &&
      !isType("Rock") && !isType("Ground") && !isType("Steel") &&
      !["ABILITY_SAND_VEIL", "ABILITY_SAND_FORCE", "ABILITY_SAND_RUSH", "ABILITY_OVERCOAT"].includes(ability) &&
      hold !== "HOLD_EFFECT_SAFETY_GOGGLES"
    )
      fixed.push({ hp: frac(16), name: "sandstorm damage" });
    if (field.weather === "hail") {
      if (ability === "ABILITY_ICE_BODY") fixed.push({ hp: -frac(16), name: "Ice Body recovery" });
      else if (
        !isType("Ice") &&
        !["ABILITY_SNOW_CLOAK", "ABILITY_OVERCOAT", "ABILITY_SLUSH_RUSH"].includes(ability) &&
        hold !== "HOLD_EFFECT_SAFETY_GOGGLES"
      )
        fixed.push({ hp: frac(16), name: "hail damage" });
    }
  }
  if (field.terrain === "grassy" && grounded && !semiInvulnerable) fixed.push({ hp: -frac(16), name: "Grassy Terrain recovery" });
  // End-of-turn abilities. Quirk: the sun damage from Dry Skin / Solar Power has no Magic Guard check.
  if ((ability === "ABILITY_DRY_SKIN" || ability === "ABILITY_SOLAR_POWER") && inSun)
    fixed.push({ hp: frac(8), name: `${ability === "ABILITY_DRY_SKIN" ? "Dry Skin" : "Solar Power"} damage` });
  else if (ability === "ABILITY_DRY_SKIN" && inRain) fixed.push({ hp: -frac(8), name: "Dry Skin recovery" });
  else if (ability === "ABILITY_RAIN_DISH" && inRain) fixed.push({ hp: -frac(16), name: "Rain Dish recovery" });
  // Items
  if (hold === "HOLD_EFFECT_LEFTOVERS" || (hold === "HOLD_EFFECT_BLACK_SLUDGE" && isType("Poison")))
    fixed.push({ hp: -frac(16), name: `${hold === "HOLD_EFFECT_LEFTOVERS" ? "Leftovers" : "Black Sludge"} recovery` });
  else if (hold === "HOLD_EFFECT_BLACK_SLUDGE" && !magicGuard) fixed.push({ hp: frac(8), name: "Black Sludge damage" });
  else if (hold === "HOLD_EFFECT_STICKY_BARB" && !magicGuard) fixed.push({ hp: frac(8), name: "Sticky Barb damage" });
  const bigRoot = (hp: number) => Math.max(1, hold === "HOLD_EFFECT_BIG_ROOT" ? Math.floor((hp * 3) / 2) : hp);
  if (b.rooted) fixed.push({ hp: -bigRoot(frac(16)), name: "Ingrain recovery" });
  if (b.aquaRing) fixed.push({ hp: -bigRoot(frac(16)), name: "Aqua Ring recovery" });
  if (b.leechSeeded && !magicGuard) fixed.push({ hp: frac(8), name: "Leech Seed damage" });
  if (b.leechFrom)
    fixed.push(b.leechFrom.liquidOoze
      ? { hp: bigRoot(b.leechFrom.hp), name: "Liquid Ooze damage (Leech Seed)" }
      : { hp: -bigRoot(b.leechFrom.hp), name: "Leech Seed recovery" });

  // Status: poison is fixed, bad poison grows each turn.
  let toxic = false;
  if (!magicGuard && (b.status === "psn" || b.status === "tox")) {
    if (ability === "ABILITY_POISON_HEAL") fixed.push({ hp: -frac(8), name: "Poison Heal recovery" });
    else if (b.status === "psn") fixed.push({ hp: frac(8), name: "poison damage" });
    else toxic = true;
  }
  const after: { hp: number; name: string }[] = [];
  if (b.status === "brn" && !magicGuard) {
    let d = Math.floor(maxHP / 16); // B_BURN_DAMAGE = GEN_7
    if (ability === "ABILITY_HEATPROOF") d = Math.floor(d / 2);
    after.push({ hp: Math.max(1, d), name: "burn damage" });
  }
  if (b.cursed && !magicGuard) after.push({ hp: frac(4), name: "Curse damage" });

  const parts = [...fixed.map((f) => f.name), ...(toxic ? ["bad poison damage"] : []), ...after.map((f) => f.name)];
  return {
    parts,
    steps: (turn) => [
      ...fixed.map((f) => f.hp),
      ...(toxic ? [frac(16) * Math.min(turn, 15)] : []),
      ...after.map((f) => f.hp),
    ],
  };
}
