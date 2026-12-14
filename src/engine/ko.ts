// Turns a damage result into "how many hits to KO", counting what stops a KO at full HP:
// Focus Sash and Sturdy (Cmd_adjustdamage), Focus Band's chance, and Mimikyu's Disguise.
// Assumes no recovery, no chip damage, and the same roll on every hit.

import type { Battler } from "./battle.ts";
import type { DamageResult } from "./damage.ts";

export interface KoSummary {
  /** Fewest and most uses of the move to KO (highest and lowest roll). */
  best: number;
  worst: number;
  /** Chance that the first use KOs, 0..1 (hit chance included for one-hit KO moves). */
  firstUseKo: number;
  text: string;
}

export function koSummary(r: DamageResult, defender: Battler): KoSummary | null {
  if (!r.rolls.length) return null;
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

const pct = (x: number) => `${Math.round(x * 1000) / 10}%`;
