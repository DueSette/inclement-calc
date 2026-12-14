// Opening the calc from NuzDiary with the run's Pokémon.
//
// NuzDiary opens   https://<calc>/#nuzdiary=<data>
// where <data> is the JSON below, UTF-8, base64url-encoded (no padding). It's in the fragment (#), so it never
// reaches a server. Numbers are the save's own, decoded here with Inclement's tables (species, move and item
// constants from its source): NuzDiary doesn't need to know Inclement's numbering.
//
// {
//   "v": 1,
//   "source": "NuzDiary",
//   "game": "inclement-emerald",
//   "run": "My run",                       // optional, shown when asking to import
//   "mons": [{
//     "pid": 123456789,                    // personality value: matches the same Pokémon on the next import
//     "species": 230,                      // the save's species number (Inclement's SPECIES_ constant)
//     "nickname": "Splash",                // optional; omit when it's just the species name
//     "level": 40,
//     "nature": "Modest",                  // name, or 0-24 (personality % 25)
//     "abilityNum": 0,                     // optional: ability slot 0-2 (falls back to slot 0 like the game)
//     "item": 273,                         // optional: the save's item number, 0 = none
//     "moves": [57, 406, 58, 430],         // the save's move numbers
//     "ivs": { "hp": 31, "atk": 0, "def": 31, "spa": 31, "spd": 31, "spe": 31 },   // optional, default 31
//     "evs": { "hp": 0, "atk": 0, "def": 0, "spa": 252, "spd": 4, "spe": 252 },    // optional, default 0
//     "state": "party"                     // "party" | "box" | "dead"
//   }]
// }

import { items, meta, moves, species, type Stats } from "./data/inclement.ts";
import type { ImportedMon } from "./sets.ts";

export interface HandoffMon {
  pid?: number;
  species: number;
  nickname?: string;
  level: number;
  nature?: string | number;
  abilityNum?: number;
  item?: number;
  moves?: number[];
  ivs?: Partial<Stats>;
  evs?: Partial<Stats>;
  state?: "party" | "box" | "dead";
}

export interface Handoff {
  v: 1;
  source?: string;
  game?: string;
  run?: string;
  mons: HandoffMon[];
}

export interface DecodedMon {
  pid?: number;
  state: "party" | "box" | "dead";
  mon: ImportedMon;
}

export interface DecodedHandoff {
  /** Where it came from, for the import prompt: "NuzDiary" or "your save file". */
  from?: string;
  run?: string;
  mons: DecodedMon[];
  errors: string[];
}

const byId = <T extends { id?: number }>(table: Record<string, T>) => {
  const m = new Map<number, string>();
  for (const [k, v] of Object.entries(table)) if (typeof v.id === "number" && !m.has(v.id)) m.set(v.id, k);
  return m;
};
const SPECIES_BY_ID = byId(species as Record<string, { id?: number }>);
const MOVES_BY_ID = byId(moves as Record<string, { id?: number }>);
const ITEMS_BY_ID = byId(items as Record<string, { id?: number }>);
const NATURES = meta.natures as string[];
const STATS = ["hp", "atk", "def", "spa", "spd", "spe"] as const;

const HASH_KEY = "nuzdiary";

export function encodeHandoff(h: Handoff): string {
  const bytes = new TextEncoder().encode(JSON.stringify(h));
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function decodeHandoffData(data: string): Handoff {
  const b64 = data.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4));
  const json = new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
  return JSON.parse(json);
}

/** The hand-off in a URL fragment ("#nuzdiary=..."), or null if there is none. Throws if it can't be read. */
export function handoffFromHash(hash: string): Handoff | null {
  const params = new URLSearchParams(hash.replace(/^#/, ""));
  const data = params.get(HASH_KEY);
  return data ? decodeHandoffData(data) : null;
}

const clampStat = (v: unknown, max: number, dflt: number) => (typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(0, Math.round(v))) : dflt);

export function decodeHandoff(h: Handoff): DecodedHandoff {
  const out: DecodedHandoff = { from: "NuzDiary", run: h.run, mons: [], errors: [] };
  if (h.v !== 1 || !Array.isArray(h.mons)) {
    out.errors.push("This link is from a newer NuzDiary than this calc understands.");
    return out;
  }
  if (h.game && h.game !== "inclement-emerald") out.errors.push(`This calc is for Inclement Emerald; the run is "${h.game}".`);
  h.mons.forEach((m, i) => {
    const sp = SPECIES_BY_ID.get(m.species);
    const who = m.nickname ?? (sp ? species[sp].name : `#${m.species}`);
    if (!sp || sp === "SPECIES_NONE") {
      out.errors.push(`Pokémon ${i + 1}: unknown species number ${m.species}`);
      return;
    }
    const abilities = species[sp].abilities;
    const slot = typeof m.abilityNum === "number" && m.abilityNum >= 0 && m.abilityNum < abilities.length ? m.abilityNum : 0;
    // GetAbilityBySpecies: an empty slot falls back to slot 0.
    const ability = abilities[slot] && abilities[slot] !== "ABILITY_NONE" ? abilities[slot]! : abilities[0] ?? "ABILITY_NONE";
    const nature = typeof m.nature === "number" ? NATURES[m.nature % 25] : NATURES.find((n) => n.toLowerCase() === String(m.nature ?? "").toLowerCase());
    if (m.nature !== undefined && !nature) out.errors.push(`${who}: unknown nature "${m.nature}"`);
    let item = "";
    if (m.item) {
      item = ITEMS_BY_ID.get(m.item) ?? "";
      if (!item) out.errors.push(`${who}: unknown item number ${m.item}`);
    }
    const mv: string[] = [];
    for (const id of m.moves ?? []) {
      if (!id) continue;
      const k = MOVES_BY_ID.get(id);
      if (k) mv.push(k);
      else out.errors.push(`${who}: unknown move number ${id}`);
    }
    while (mv.length < 4) mv.push("");
    const stats = (s: Partial<Stats> | undefined, max: number, dflt: number) =>
      Object.fromEntries(STATS.map((k) => [k, clampStat(s?.[k], max, dflt)])) as unknown as Stats;
    out.mons.push({
      pid: m.pid,
      state: m.state === "dead" || m.state === "box" ? m.state : "party",
      mon: {
        nickname: m.nickname || undefined,
        species: sp,
        level: Math.min(100, Math.max(1, Math.round(m.level || 1))),
        nature: nature ?? "Hardy",
        ability,
        item: item === "ITEM_NONE" ? "" : item,
        ivs: stats(m.ivs, 31, 31),
        evs: stats(m.evs, 255, 0),
        moves: mv.slice(0, 4),
      },
    });
  });
  return out;
}
