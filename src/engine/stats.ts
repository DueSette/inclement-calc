// Stats as the game computes them (pokemon.c CalculateMonStats, ModifyStatByNature).

import { meta, species as allSpecies, type Stats } from "../data/inclement.ts";
import { div } from "./fixed.ts";

const NATURE_ORDER = ["atk", "def", "spe", "spa", "spd"] as const;

export function calcStats(speciesId: string, level: number, ivs: Stats, evs: Stats, nature: string): Stats {
  const sp = allSpecies[speciesId];
  const b = sp.baseStats;
  const mods = (meta.natureStats as Record<string, number[]>)[nature] ?? [0, 0, 0, 0, 0];
  const stat = (key: (typeof NATURE_ORDER)[number]) => {
    let n = div((2 * b[key] + ivs[key] + div(evs[key], 4)) * level, 100) + 5;
    const m = mods[NATURE_ORDER.indexOf(key)];
    if (m === 1) n = div(n * 110, 100);
    else if (m === -1) n = div(n * 90, 100);
    return n;
  };
  const hp =
    speciesId === "SPECIES_SHEDINJA" ? 1 : div((2 * b.hp + ivs.hp + div(evs.hp, 4)) * level, 100) + level + 10;
  return { hp, atk: stat("atk"), def: stat("def"), spa: stat("spa"), spd: stat("spd"), spe: stat("spe") };
}

/** gStatStageRatios: stage -6..+6 → [numerator, denominator]. */
export const STAT_STAGE_RATIOS: [number, number][] = [
  [10, 40], [10, 35], [10, 30], [10, 25], [10, 20], [10, 15],
  [10, 10],
  [15, 10], [20, 10], [25, 10], [30, 10], [35, 10], [40, 10],
];
