// Turns a damage result into "how many hits to KO", counting what stops a KO at full HP:
// Focus Sash and Sturdy (Cmd_adjustdamage), Focus Band's chance, and Mimikyu's Disguise.
// Assumes no recovery, no chip damage, and the same roll on every hit.

import type { Battler } from "./battle.ts";
import type { DamageResult } from "./damage.ts";
import type { Residual } from "./residual.ts";

export interface KoSummary {
  /** Fewest and most uses of the move to KO (highest and lowest roll). */
  best: number;
  worst: number;
  /** Chance that the first use KOs, 0..1 (hit chance included for one-hit KO moves). */
  firstUseKo: number;
  text: string;
}

/** With `residual`, end-of-turn damage and healing count too: each turn is one use of the move, then the
 * end-of-turn effects in order (a KO by them counts for that turn). */
export function koSummary(r: DamageResult, defender: Battler, residual?: Residual): KoSummary | null {
  if (!r.rolls.length) return null;
  if (residual && residual.parts.length && r.hitChance === undefined) return koWithResidual(r, defender, residual);
  const hp = defender.hp;
  const hits = r.hits ?? [{ count: 1, chance: 1 }];
  const minHits = Math.min(...hits.map((h) => h.count));
  const maxHits = Math.max(...hits.map((h) => h.count));
  const lo = r.rolls[0] * minHits;
  const hi = r.rolls[r.rolls.length - 1] * maxHits;
  let best = Math.ceil(hp / hi);
  let worst = Math.ceil(hp / lo);
  // Share of rolls (and hit counts) whose first use deals at least the target's HP.
  let firstUseKo = hits.reduce((t, h) => t + h.chance * (r.rolls.filter((d) => d * h.count >= hp).length / r.rolls.length), 0);
  const notes: string[] = [];

  if (r.disguise) {
    // The first hit only breaks the disguise; a multi-hit move keeps hitting afterwards.
    if (maxHits === 1) {
      best++;
      worst++;
      firstUseKo = 0;
    } else {
      firstUseKo = hits.reduce(
        (t, h) => t + h.chance * (r.rolls.filter((d) => d * (h.count - 1) >= hp).length / r.rolls.length),
        0,
      );
    }
    notes.push("Disguise takes the first hit");
  } else if (r.hangsOn && maxHits === 1 && firstUseKo > 0) {
    // Leaves it at 1 HP; the next use finishes it.
    if (best === 1) best = 2;
    if (worst === 1) worst = 2;
    firstUseKo = 0;
    notes.push(`${r.hangsOn} leaves it at 1 HP`);
  }
  if (r.hitChance !== undefined) {
    firstUseKo *= r.hitChance;
    notes.push(`hits ${Math.round(r.hitChance * 100)}% of the time`);
  }
  if (r.focusBand) notes.push(`Focus Band: ${r.focusBand}% to hang on at 1 HP`);

  let text: string;
  if (r.hitChance !== undefined) text = firstUseKo > 0 ? "OHKO if it hits" : "no KO";
  else if (best === 1 && firstUseKo >= 1) text = "guaranteed OHKO";
  else if (best === 1) text = `${pct(firstUseKo)} to OHKO, else ${Math.max(2, worst) === 2 ? "2HKO" : `2–${worst}HKO`}`;
  else text = best === worst ? `${best}HKO` : `${best}–${worst}HKO`;
  if (notes.length) text += ` (${notes.join("; ")})`;
  return { best, worst, firstUseKo, text };
}

const MAX_TURNS = 64;

/** "A", "A and B", "A, B and C". */
export const listText = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

function koWithResidual(r: DamageResult, defender: Battler, residual: Residual): KoSummary {
  const max = defender.stats.hp;
  const hits = r.hits ?? [{ count: 1, chance: 1 }];
  const minHits = Math.min(...hits.map((h) => h.count));
  const maxHits = Math.max(...hits.map((h) => h.count));
  const notes: string[] = [];
  if (r.disguise) notes.push("Disguise takes the first hit");
  /** Turns until it faints, using the same roll every turn; Infinity if not within MAX_TURNS. */
  const turnsToKo = (roll: number, count: number) => {
    let hp = defender.hp;
    for (let t = 1; t <= MAX_TURNS; t++) {
      const landed = r.disguise && t === 1 ? count - 1 : count;
      const dmg = roll * landed;
      if (r.hangsOn && maxHits === 1 && t === 1 && hp === max && dmg >= hp) hp = 1;
      else hp -= dmg;
      if (hp <= 0) return t;
      for (const step of residual.steps(t)) {
        if (step < 0) {
          if (hp < max) hp = Math.min(max, hp - step);
        } else hp -= step;
        if (hp <= 0) return t;
      }
    }
    return Infinity;
  };
  const best = turnsToKo(r.rolls[r.rolls.length - 1], maxHits);
  const worst = turnsToKo(r.rolls[0], minHits);
  const firstUseKo = hits.reduce((t, h) => t + h.chance * (r.rolls.filter((d) => turnsToKo(d, h.count) === 1).length / r.rolls.length), 0);
  if (r.hangsOn && maxHits === 1 && defender.hp === max && r.rolls[r.rolls.length - 1] >= max) notes.push(`${r.hangsOn} leaves it at 1 HP`);
  if (r.focusBand) notes.push(`Focus Band: ${r.focusBand}% to hang on at 1 HP`);
  const n = (k: number) => (k === Infinity ? `${MAX_TURNS}+` : String(k));
  let text: string;
  if (best === Infinity) text = "no KO";
  else if (best === 1 && firstUseKo >= 1) text = "guaranteed OHKO";
  else if (best === 1) text = `${pct(firstUseKo)} to OHKO, else ${Math.max(2, worst) === 2 ? "2HKO" : `2–${n(worst)}HKO`}`;
  else text = best === worst ? `${best}HKO` : `${best}–${n(worst)}HKO`;
  text += ` after ${listText(residual.parts)}`;
  if (notes.length) text += ` (${notes.join("; ")})`;
  return { best, worst, firstUseKo, text };
}

const pct = (x: number) => `${Math.round(x * 1000) / 10}%`;
