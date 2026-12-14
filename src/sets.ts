// Import and export Pokémon in the Showdown text format, the one every damage calc reads:
//
//   Nickname (Kingdra) (F) @ Leftovers
//   Ability: Swift Swim
//   Level: 40
//   EVs: 252 SpA / 4 SpD / 252 Spe
//   Modest Nature
//   IVs: 0 Atk
//   - Surf
//   - Dragon Pulse
//
// Names are matched on letters and digits only, against both the game's name (which the game sometimes
// shortens: "Never-MeltIce", "CompoundEyes") and its constant (ITEM_NEVER_MELT_ICE), so Showdown spellings work.

import { abilities, items, meta, moves, species, type Stats } from "./data/inclement.ts";

// Same as ui.tsx's (kept here so this file has no React and runs in tests).
const speciesLabel = (k: string) => {
  const s = species[k];
  return s ? (s.form ? `${s.name}-${s.form}` : s.name) : k;
};

export interface ImportedMon {
  nickname?: string;
  species: string;
  level: number;
  nature: string;
  ability: string;
  /** "" = no item. */
  item: string;
  ivs: Stats;
  evs: Stats;
  /** Up to 4; "" for empty slots. */
  moves: string[];
}

export interface ImportResult {
  mons: ImportedMon[];
  /** One line per problem, e.g. `Set 2: unknown move "Hyper Beem"`. */
  errors: string[];
}

const norm = (s: string) => s.toLowerCase().normalize("NFKD").replace(/♀/g, "f").replace(/♂/g, "m").replace(/[^a-z0-9]/g, "");

function index(table: Record<string, { name?: string }>, prefix: string, extra: (id: string) => string[] = () => []) {
  const map = new Map<string, string>();
  for (const [id, v] of Object.entries(table)) {
    const keys = [id.slice(prefix.length), v.name ?? "", ...extra(id)];
    for (const k of keys) if (k && !map.has(norm(k))) map.set(norm(k), id);
  }
  return map;
}

// Showdown regional forms say "-Alola" / "-Galar"; the game's constants say ALOLAN / GALARIAN.
const speciesIndex = index(species, "SPECIES_", (id) => {
  const rest = id.slice("SPECIES_".length);
  const out = [speciesLabel(id)];
  if (rest.endsWith("_ALOLAN")) out.push(rest.replace(/_ALOLAN$/, "_ALOLA"));
  if (rest.endsWith("_GALARIAN")) out.push(rest.replace(/_GALARIAN$/, "_GALAR"));
  return out;
});
// Base species first: "Rotom" must find SPECIES_ROTOM, not a form that shares the name.
// (Megas and some forms carry the plain name; the base is the one whose constant matches it.)
for (const [id, v] of Object.entries(species))
  if (v.name && norm(id.slice("SPECIES_".length)) === norm(v.name)) speciesIndex.set(norm(v.name), id);
/** Showdown form names that differ from the game's ("Wormadam-Sandy" → SANDY_CLOAK, "Darmanitan-Galar-Zen" →
 * ZEN_MODE_GALARIAN): the constant must start with the base name and contain every other part; shortest wins. */
function findForm(name: string): string | undefined {
  const [base, ...parts] = name.split("-").map(norm).filter(Boolean);
  if (!base || !parts.length) return undefined;
  const ids = Object.keys(species).filter((id) => {
    const words = id.slice("SPECIES_".length).toLowerCase().split("_");
    return norm(words[0]) === base && parts.every((p) => words.slice(1).some((w) => w.startsWith(p)));
  });
  return ids.sort((a, b) => a.length - b.length)[0];
}
/** A species by name, Showdown or game spelling ("Rattata-Alola", "Mr. Mime", "Rotom-Wash"). */
export const findSpecies = (name: string): string | undefined => speciesIndex.get(norm(name)) ?? findForm(name);
const moveIndex = index(moves, "MOVE_");
const itemIndex = index(items, "ITEM_");
const abilityIndex = index(abilities, "ABILITY_");
const NATURES = meta.natures as string[];

const STAT_KEYS: Record<string, keyof Stats> = { hp: "hp", atk: "atk", def: "def", spa: "spa", spd: "spd", spe: "spe" };
const STAT_LABEL: Record<keyof Stats, string> = { hp: "HP", atk: "Atk", def: "Def", spa: "SpA", spd: "SpD", spe: "Spe" };

function parseSpread(line: string, base: Stats, max: number, errs: string[]): Stats {
  const out = { ...base };
  for (const part of line.split("/")) {
    const m = part.trim().match(/^(\d+)\s+(\w+)$/);
    const key = m && STAT_KEYS[m[2].toLowerCase()];
    if (!m || !key) {
      errs.push(`can't read "${part.trim()}"`);
      continue;
    }
    out[key] = Math.min(max, Number(m[1]));
  }
  return out;
}

export function parseSets(text: string): ImportResult {
  const result: ImportResult = { mons: [], errors: [] };
  const blocks = text.replace(/\r/g, "").split(/\n\s*\n/).map((b) => b.split("\n").map((l) => l.trim()).filter(Boolean)).filter((b) => b.length);
  blocks.forEach((lines, bi) => {
    const errs: string[] = [];
    // First line: [Nickname (]Species[)] [(M|F)] [@ Item]
    let head = lines[0];
    let item = "";
    const at = head.lastIndexOf(" @ ");
    if (at >= 0) {
      const itemName = head.slice(at + 3).trim();
      head = head.slice(0, at).trim();
      item = itemIndex.get(norm(itemName)) ?? "";
      if (!item) errs.push(`unknown item "${itemName}"`);
    }
    head = head.replace(/\s*\((M|F)\)\s*$/, "");
    let nickname: string | undefined;
    let speciesName = head;
    const paren = head.match(/^(.*\S)\s*\(([^()]+)\)$/);
    if (paren) {
      nickname = paren[1];
      speciesName = paren[2];
    }
    const sp = findSpecies(speciesName);
    if (!sp) {
      result.errors.push(`Set ${bi + 1}: unknown Pokémon "${speciesName}"`);
      return;
    }
    const mon: ImportedMon = {
      nickname: nickname && norm(nickname) !== norm(speciesName) ? nickname : undefined,
      species: sp,
      level: 100,
      nature: "Hardy",
      ability: species[sp].abilities.find(Boolean) ?? "ABILITY_NONE",
      item,
      ivs: { hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 31 },
      evs: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
      moves: [],
    };
    for (const line of lines.slice(1)) {
      let m: RegExpMatchArray | null;
      if ((m = line.match(/^Ability:\s*(.+)$/i))) {
        const a = abilityIndex.get(norm(m[1]));
        if (a) mon.ability = a;
        else errs.push(`unknown ability "${m[1]}"`);
      } else if ((m = line.match(/^Level:\s*(\d+)/i))) mon.level = Math.min(100, Math.max(1, Number(m[1])));
      else if ((m = line.match(/^EVs:\s*(.+)$/i))) mon.evs = parseSpread(m[1], { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 }, 255, errs);
      else if ((m = line.match(/^IVs:\s*(.+)$/i))) mon.ivs = parseSpread(m[1], mon.ivs, 31, errs);
      else if ((m = line.match(/^(\w+)\s+Nature$/i))) {
        const n = NATURES.find((x) => norm(x) === norm(m![1]));
        if (n) mon.nature = n;
        else errs.push(`unknown nature "${m[1]}"`);
      } else if ((m = line.match(/^[-~]\s*(.+)$/))) {
        // "Hidden Power [Fire]": the game works out the type from the IVs.
        const name = m[1].replace(/\s*\[.*\]\s*$/, "");
        const mv = moveIndex.get(norm(name));
        if (!mv) errs.push(`unknown move "${m[1]}"`);
        else if (mon.moves.length < 4) mon.moves.push(mv);
      }
      // Shiny, Happiness, Tera Type, Gigantamax, Pokéball...: not used here.
    }
    while (mon.moves.length < 4) mon.moves.push("");
    for (const e of errs) result.errors.push(`Set ${bi + 1} (${nickname ?? speciesLabel(sp)}): ${e}`);
    result.mons.push(mon);
  });
  return result;
}

const nameOf = (table: Record<string, { name?: string }>, id: string) => table[id]?.name ?? id;

export function exportSet(m: ImportedMon): string {
  const label = speciesLabel(m.species);
  const lines = [`${m.nickname ? `${m.nickname} (${label})` : label}${m.item ? ` @ ${nameOf(items, m.item)}` : ""}`];
  lines.push(`Ability: ${nameOf(abilities, m.ability)}`);
  if (m.level !== 100) lines.push(`Level: ${m.level}`);
  const spread = (s: Stats, skip: number) =>
    (Object.keys(STAT_LABEL) as (keyof Stats)[]).filter((k) => s[k] !== skip).map((k) => `${s[k]} ${STAT_LABEL[k]}`).join(" / ");
  const evs = spread(m.evs, 0);
  if (evs) lines.push(`EVs: ${evs}`);
  lines.push(`${m.nature} Nature`);
  const ivs = spread(m.ivs, 31);
  if (ivs) lines.push(`IVs: ${ivs}`);
  for (const mv of m.moves) if (mv) lines.push(`- ${nameOf(moves, mv)}`);
  return lines.join("\n");
}
