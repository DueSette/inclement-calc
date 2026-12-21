// Entry hazard damage when a Pokémon switches in, from Inclement's switch-in code (battle_script_commands.c,
// the switch-in effects command) and IsBattlerGrounded / IsBattlerAffectedByHazards (battle_util.c @ 93e9673).
// Our own code: the rules are the game's, the code is not copied.
//
// Spikes:       maxHP / ((5 - layers) * 2), at least 1. Not for Magic Guard, Heavy-Duty Boots, or ungrounded.
// Stealth Rock: maxHP / 32, 16, 8, 4 or 2 by Rock effectiveness on type 1 and type 2 (not a third type), at least 1.
//               Not for Magic Guard or Heavy-Duty Boots; flying Pokémon are hit.
// Toxic Spikes and Sticky Web do no damage (they poison / lower Speed); the AI still sees them.

import { items, species as allSpecies, typeChartFor } from "../data/inclement.ts";
import type { Battler, Field, Side } from "./battle.ts";

export interface HazardDamage {
  damage: number;
  /** What hit it, e.g. ["Stealth Rock", "2 layers of Spikes"]. */
  parts: string[];
}

export function entryHazardDamage(b: Battler, side: Side, field: Field): HazardDamage {
  const out: HazardDamage = { damage: 0, parts: [] };
  const maxHP = b.stats.hp;
  const ability = b.gastroAcid ? "ABILITY_NONE" : b.ability;
  // GetBattlerHoldEffect(battler, TRUE): Embargo, Magic Room and Klutz turn the item off.
  const hold =
    b.embargo || field.magicRoom || ability === "ABILITY_KLUTZ"
      ? "HOLD_EFFECT_NONE"
      : (b.item && items[b.item]?.holdEffect) || "HOLD_EFFECT_NONE";
  if (ability === "ABILITY_MAGIC_GUARD" || hold === "HOLD_EFFECT_HEAVY_DUTY_BOOTS") return out;

  const types = b.types ?? allSpecies[b.species].types;
  const type1 = types[0];
  const type2 = types[1] ?? types[0];
  const grounded = (() => {
    if (hold === "HOLD_EFFECT_IRON_BALL") return true;
    if (field.gravity || b.rooted || b.smackedDown) return true;
    if (b.telekinesis || b.magnetRise) return false;
    if (hold === "HOLD_EFFECT_AIR_BALLOON") return false;
    if (ability === "ABILITY_LEVITATE") return false;
    if (type1 === "Flying" || type2 === "Flying" || b.type3 === "Flying") return false;
    return true;
  })();

  const layers = Math.min(3, side.spikes ?? 0);
  if (layers > 0 && grounded) {
    out.damage += Math.max(1, Math.floor(maxHP / ((5 - layers) * 2)));
    out.parts.push(layers === 1 ? "1 layer of Spikes" : `${layers} layers of Spikes`);
  }
  if (side.stealthRock) {
    const rock = typeChartFor(field.inverse).Rock;
    let mult = rock[type1];
    if (type2 !== type1) mult *= rock[type2];
    const divisor = ({ 0.25: 32, 0.5: 16, 1: 8, 2: 4, 4: 2 } as Record<number, number>)[mult];
    if (divisor) {
      out.damage += Math.max(1, Math.floor(maxHP / divisor));
      out.parts.push("Stealth Rock");
    }
  }
  return out;
}
