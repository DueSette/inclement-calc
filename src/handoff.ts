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
//   }],
//   // Optional, to open the calc on a fight:
//   "trainer": { "name": "Roxanne", "location": "Rustboro City", "kind": "gym-leader",
//                "species": ["Aron", "Tyrunt", { "name": "Rattata", "form": "Alola" }], "double": false },
//   "playerLevel": 15,                     // for trainers whose levels follow yours
//   "difficulty": "hard"                   // "normal" | "hard" | "challenge" | "insanity"
// }
//
// "mons" may be empty (just open the fight). When every Pokémon sent is already saved here (same pid), they're
// updated without asking. The first living party member goes in slot A (and the second in slot B for doubles).
//
// The trainer is matched against Inclement's trainers: same name (letters and digits only, "&" as "and", a class
// prefix like "Leader" ignored), then the most party species in common (which picks the right rival starter and
// rematch), then double/single, then words of the location found in the trainer's constant (Spenser in Fortree).

import { items, meta, moves, species, trainers, type Stats } from "./data/inclement.ts";
import { findSpecies, type ImportedMon } from "./sets.ts";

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

export interface HandoffTrainer {
  name: string;
  location?: string;
  kind?: string;
  /** Display names ("Mr. Mime", "Rattata-Alola") or { name, form }. */
  species?: (string | { name: string; form?: string })[];
  double?: boolean;
}

export interface Handoff {
  v: 1;
  source?: string;
  game?: string;
  run?: string;
  mons: HandoffMon[];
  trainer?: HandoffTrainer;
  playerLevel?: number;
  difficulty?: string;
}

export interface DecodedMon {
  pid?: number;
  state: "party" | "box" | "dead";
  mon: ImportedMon;
}

export interface DecodedHandoff {
  /** The matched TRAINER_ key, when a trainer was sent and found. */
  trainer?: string;
  /** Sent trainer that wasn't found, for a note. */
  trainerMissing?: string;
  playerLevel?: number;
  /** "Normal" | "Hard" | "Challenge" | "Insanity" */
  difficulty?: string;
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
  if (h.trainer?.name) {
    const key = matchTrainer(h.trainer);
    if (key) out.trainer = key;
    else out.trainerMissing = h.trainer.name;
  }
  if (typeof h.playerLevel === "number" && h.playerLevel >= 1) out.playerLevel = Math.min(100, Math.round(h.playerLevel));
  const diff = ["Normal", "Hard", "Challenge", "Insanity"].find((d) => d.toLowerCase() === String(h.difficulty ?? "").toLowerCase());
  if (diff) out.difficulty = diff;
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

// ---------- Trainer matching ----------

const plain = (s: string) => s.toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9]/g, "");
const CLASSES = [...new Set(Object.values(trainers).map((t) => (t as { class?: string }).class).filter(Boolean) as string[])]
  .map(plain)
  .sort((a, b) => b.length - a.length);
/** "Leader Roxanne" → "roxanne" */
function trainerName(name: string): string {
  const p = plain(name);
  const cls = CLASSES.find((c) => p.startsWith(c) && p.length > c.length);
  return cls ? p.slice(cls.length) : p;
}

export function matchTrainer(t: HandoffTrainer): string | undefined {
  const name = trainerName(t.name);
  const candidates = Object.entries(trainers).filter(([, x]) => plain(x.name) === name || trainerName(x.name) === name);
  if (!candidates.length) return undefined;
  const wanted = (t.species ?? [])
    .map((s) => (typeof s === "string" ? findSpecies(s) : findSpecies(s.form ? `${s.name}-${s.form}` : s.name)))
    .filter((s): s is string => !!s);
  const locationWords = (t.location ?? "").toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2);
  let best: string | undefined;
  let bestScore = -1;
  for (const [key, x] of candidates) {
    const party = x.party.map((m) => m.species);
    const overlap = wanted.filter((s) => party.includes(s)).length;
    const extra = Math.max(0, party.length - wanted.length); // fewer unexplained Pokémon is better
    const id = key.toLowerCase();
    const loc = locationWords.filter((w) => id.includes(w)).length;
    const score = overlap * 100 - (wanted.length ? extra : 0) + (t.double !== undefined && !!x.double === t.double ? 20 : 0) + loc * 5;
    if (score > bestScore) {
      bestScore = score;
      best = key;
    }
  }
  return best;
}
