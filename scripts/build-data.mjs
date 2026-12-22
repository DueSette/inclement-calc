// Builds the calculator's Inclement Emerald data from the game's source files.
//
// Reads data-source/inclement/ (fetch it with scripts/download-source.sh) and writes
// JSON into data-source/generated/inclement/ (git-ignored, local only). We take facts from the source (stats, moves, teams);
// we copy none of its code.
//
//   node scripts/build-data.mjs              # the released build (REBALANCED_VERSION on)
//   node scripts/build-data.mjs --vanilla    # the same source with REBALANCED_VERSION off
//                                            # → data-source/generated/inclement-vanilla/

import { mkdirSync, readdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Defines, loadC, loadHeaders, parseTables, stripComments } from "./lib/cparse.mjs";
import { buildAreas } from "./lib/walk-order.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SRC = join(ROOT, "data-source/inclement");
const vanilla = process.argv.includes("--vanilla");
const OUT = join(ROOT, "data-source/generated", vanilla ? "inclement-vanilla" : "inclement");

if (!existsSync(SRC)) {
  console.error("Missing data-source/inclement/. Run scripts/download-source.sh first.");
  process.exit(1);
}

// include/global.h defines these four; REBALANCED_VERSION is on in the released source.
const defines = new Defines({ BATTLE_ENGINE: "", POKEMON_EXPANSION: "", ITEM_EXPANSION: "" });
if (!vanilla) defines.define("REBALANCED_VERSION", "");
const constDir = join(SRC, "include/constants");
loadHeaders(
  readdirSync(constDir)
    .filter((f) => f.endsWith(".h"))
    .map((f) => join(constDir, f)),
  defines,
);

const read = (rel) => parseTables(loadC(join(SRC, rel), defines));
const num = (expr) => {
  const v = defines.eval(expr);
  if (Number.isNaN(v)) throw new Error(`Can't evaluate ${JSON.stringify(expr)}`);
  return v;
};
const str = (v) => (v && typeof v === "object" && "str" in v ? decodeText(v.str) : String(v));
const flagList = (expr) =>
  !expr || expr === "0"
    ? []
    : String(expr)
        .split("|")
        .map((s) => s.trim().replace(/^\(|\)$/g, ""))
        .filter((s) => s && s !== "0");

/** Game text → plain text. */
function decodeText(s) {
  return s
    .replace(/\{PKMN\}/g, "Pkmn")
    .replace(/\{POKEBLOCK\}/g, "Pokéblock")
    .replace(/\\n|\\l|\\p/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** TYPE_ELECTRIC → Electric, SPLIT_PHYSICAL → Physical. */
const title = (constName, prefix) =>
  constName
    .slice(prefix.length)
    .toLowerCase()
    .split("_")
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join(" ");

const warnings = [];

// ---------- Names ----------

const speciesNames = read("src/data/text/species_names.h").gSpeciesNames;
const moveNames = read("src/data/text/move_names.h");
const abilityText = read("src/data/text/abilities.h").gAbilityNames;
const natureNamePtrs = read("src/data/text/nature_names.h").gNatureNamePointers;
const trainerClassNames = read("src/data/text/trainer_class_names.h").gTrainerClassNames;

// Ability descriptions are plain `static const u8 sXDescription[] = _("...");` lines.
const abilityDescStrings = {};
for (const m of stripComments(readFileSync(join(SRC, "src/data/text/abilities.h"), "utf8")).matchAll(
  /static const u8 (\w+)\[\]\s*=\s*_\("((?:[^"\\]|\\.)*)"\)/g,
)) {
  abilityDescStrings[m[1]] = decodeText(m[2]);
}
const abilityDescPtrs = read("src/data/text/abilities.h").gAbilityDescriptionPointers;

// Nature names: `static const u8 sHardyNatureName[] = _("HARDY");`
const natureStrings = {};
for (const m of readFileSync(join(SRC, "src/data/text/nature_names.h"), "utf8").matchAll(
  /static const u8 (\w+)\[\]\s*=\s*_\("([^"]*)"\)/g,
)) {
  natureStrings[m[1]] = m[2][0] + m[2].slice(1).toLowerCase();
}
const natures = Object.fromEntries(
  Object.entries(natureNamePtrs).map(([k, ptr]) => [k, natureStrings[ptr] ?? title(k, "NATURE_")]),
);

// ---------- Abilities ----------

const abilities = {};
for (const [k, v] of Object.entries(abilityText)) {
  abilities[k] = {
    id: num(k),
    name: str(v),
    desc: abilityDescStrings[abilityDescPtrs[k]] ?? "",
  };
}
const abilityName = (k) => abilities[k]?.name ?? k;

// ---------- Moves ----------

const battleMoves = read("src/data/battle_moves.h").gBattleMoves;
const moves = {};
for (const [k, m] of Object.entries(battleMoves)) {
  moves[k] = {
    id: num(k),
    name: str(moveNames.gMoveNamesLong?.[k] ?? moveNames.gMoveNames[k]),
    type: title(m.type, "TYPE_"),
    category: title(m.split, "SPLIT_"),
    power: num(m.power),
    accuracy: num(m.accuracy ?? 0),
    pp: num(m.pp),
    priority: num(m.priority),
    effect: m.effect,
    secondaryEffectChance: num(m.secondaryEffectChance),
    target: m.target,
    flags: flagList(m.flags),
    ...(m.argument !== undefined ? { argument: Number.isNaN(defines.eval(m.argument)) ? m.argument : num(m.argument) } : {}),
  };
}

const moveById = Object.fromEntries(Object.entries(moves).map(([k, m]) => [m.id, k]));

// ---------- Species ----------

const baseStats = read("src/data/pokemon/base_stats.h").gBaseStats;
const formTables = read("src/data/pokemon/form_species_tables.h");
const formPtrs = read("src/data/pokemon/form_species_table_pointers.h").gFormSpeciesIdTables;

function genderRatio(expr) {
  // Female chance in percent; null = genderless. (PERCENT_FEMALE(x) is in include/pokemon.h.)
  const m = String(expr).match(/PERCENT_FEMALE\(\s*([\d.]+)\s*\)/);
  if (m) return Number(m[1]);
  if (expr === "MON_MALE") return 0;
  if (expr === "MON_FEMALE") return 100;
  if (expr === "MON_GENDERLESS") return null;
  throw new Error(`Unknown gender ratio ${expr}`);
}

// National dex numbers: pokemon.c, SPECIES_TO_NATIONAL(X) = [SPECIES_X - 1] = NATIONAL_DEX_X.
const nationalDex = {};
for (const m of readFileSync(join(SRC, "src/pokemon.c"), "utf8").matchAll(/SPECIES_TO_NATIONAL\((\w+)\)/g)) {
  nationalDex["SPECIES_" + m[1]] = num("NATIONAL_DEX_" + m[1]);
}
for (const m of readFileSync(join(SRC, "src/pokemon.c"), "utf8").matchAll(/\[(SPECIES_\w+) - 1\] = (NATIONAL_DEX_\w+)/g)) {
  nationalDex[m[1]] = num(m[2]);
}
const dexEntries = read("src/data/pokemon/pokedex_entries.h").gPokedexEntries;
const dexWeight = {};
for (const [k, e] of Object.entries(dexEntries)) dexWeight[num(k)] = num(e.weight);
const evolutionTable = read("src/data/pokemon/evolution.h").gEvolutionTable;
const evolutions = {};
for (const [k, list] of Object.entries(evolutionTable)) {
  evolutions[k] = (Array.isArray(list) ? list : []).filter(Array.isArray).map((e) => e.map(String));
}

const species = {};
for (const [k, s] of Object.entries(baseStats)) {
  if (k === "SPECIES_NONE" || Array.isArray(s)) continue;
  const forms = formPtrs[k] ? formTables[formPtrs[k]].filter((f) => f !== "FORM_SPECIES_END") : null;
  const base = forms?.[0] ?? k;
  // A field left out of a C initializer is 0, which for types is TYPE_NORMAL.
  const types = [title(s.type1 ?? "TYPE_NORMAL", "TYPE_"), title(s.type2 ?? "TYPE_NORMAL", "TYPE_")];
  if (!s.type1 || !s.type2) warnings.push(`${k}: a type is not set in the source, so it is Normal`);
  species[k] = {
    id: num(k),
    name: str(speciesNames[k]),
    ...(base !== k
      ? { baseSpecies: base, form: title(k, base + "_") }
      : forms
        ? { forms: forms.slice(1) }
        : {}),
    types: types[0] === types[1] ? [types[0]] : types,
    baseStats: {
      hp: num(s.baseHP),
      atk: num(s.baseAttack),
      def: num(s.baseDefense),
      spa: num(s.baseSpAttack),
      spd: num(s.baseSpDefense),
      spe: num(s.baseSpeed),
    },
    // Slots 0, 1 and 2 (hidden). An empty slot falls back to slot 0 in the game.
    abilities: s.abilities.map((a) => (a === "ABILITY_NONE" ? null : a)),
    genderRatio: genderRatio(s.genderRatio),
    growthRate: s.growthRate,
    dexNum: nationalDex[k] ?? 0,
    // Hectograms, from the national dex entry (forms and Megas share their base form's entry, as in GetBattlerWeight).
    weight: dexWeight[nationalDex[k]] ?? 0,
    // Has an evolution other than Mega / Primal (CanEvolve, used by Eviolite).
    canEvolve: (evolutions[k] ?? []).some((e) => !["EVO_MEGA_EVOLUTION", "EVO_MOVE_MEGA_EVOLUTION", "EVO_PRIMAL_REVERSION"].includes(e[0])),
    // What it evolves into (not Mega / Primal), for the "evolution line" picker.
    ...((evolutions[k] ?? []).some((e) => !["EVO_MEGA_EVOLUTION", "EVO_MOVE_MEGA_EVOLUTION", "EVO_PRIMAL_REVERSION"].includes(e[0]))
      ? {
          evolvesTo: [...new Set(evolutions[k].filter((e) => !["EVO_MEGA_EVOLUTION", "EVO_MOVE_MEGA_EVOLUTION", "EVO_PRIMAL_REVERSION"].includes(e[0])).map((e) => e[2]))],
          // [method, level (EVO_LEVEL*) or 0, species], for "evolved at the level cap".
          evos: evolutions[k].filter((e) => !["EVO_MEGA_EVOLUTION", "EVO_MOVE_MEGA_EVOLUTION", "EVO_PRIMAL_REVERSION"].includes(e[0]))
            .map((e) => [e[0], e[0].startsWith("EVO_LEVEL") ? Number(e[1]) || 0 : 0, e[2]]),
        }
      : {}),
    ...((evolutions[k] ?? []).some((e) => e[0] === "EVO_MEGA_EVOLUTION")
      ? { megas: Object.fromEntries(evolutions[k].filter((e) => e[0] === "EVO_MEGA_EVOLUTION").map((e) => [e[1], e[2]])) }
      : {}),
    ...(s.flags ? { flags: flagList(s.flags) } : {}),
  };
}
// Inclement's custom Megas (Milotic, Butterfree, Machamp, Kingler, Lapras, Flygon, Kingdra) have no form table, so
// the loop above doesn't see them as forms: link each Mega Stone's target to its base species here.
for (const [k, sp] of Object.entries(species)) {
  for (const mega of Object.values(sp.megas ?? {})) {
    const m = species[mega];
    if (!m || m.baseSpecies) continue;
    const { id, name, ...rest } = m;
    species[mega] = { id, name, baseSpecies: k, form: mega.startsWith(k + "_") ? title(mega, k + "_") : "Mega", ...rest };
    sp.forms = [...new Set([...(sp.forms ?? []), mega])];
  }
}

// ---------- Level-up learnsets ----------

const learnsetTables = read("src/data/pokemon/level_up_learnsets.h");
const learnsetPtrs = read("src/data/pokemon/level_up_learnset_pointers.h").gLevelUpLearnsets;
const learnsets = {};
for (const [k, ptr] of Object.entries(learnsetPtrs)) {
  if (k === "SPECIES_NONE" || !species[k]) continue;
  learnsets[k] = (learnsetTables[ptr] ?? [])
    .filter((e) => typeof e === "string")
    .map((e) => e.match(/^LEVEL_UP_MOVE\(\s*(\d+)\s*,\s*(\w+)\s*\)$/))
    .filter(Boolean)
    .map((m) => [Number(m[1]), m[2]]);
}

// ---------- Items ----------

const itemTable = read("src/data/items.h").gItems;
const items = {};
for (const [k, it] of Object.entries(itemTable)) {
  if (k === "ITEM_NONE") continue;
  items[k] = {
    id: num(k),
    name: str(it.name),
    ...(it.holdEffect && it.holdEffect !== "HOLD_EFFECT_NONE" ? { holdEffect: it.holdEffect } : {}),
    ...(it.holdEffectParam ? { holdEffectParam: num(it.holdEffectParam) } : {}),
    // Type id for plates, gems, memories, drives; other uses elsewhere.
    ...(it.secondaryId && num(it.secondaryId) ? { secondaryId: num(it.secondaryId) } : {}),
    ...(it.battleUsage ? { battleUsage: it.battleUsage } : {}),
    pocket: it.pocket,
  };
}

// ---------- Trainers ----------

const spreads = read("src/data/trainer_spreads.h").gSets;
const parties = read("src/data/trainer_parties.h");
const trainerTable = read("src/data/trainers.h").gTrainers;
const stat6 = (arr) => {
  const v = [...(arr ?? []).map((x) => num(x))];
  while (v.length < 6) v.push(0);
  // gSets order: HP, Atk, Def, Speed, SpAtk, SpDef (MON_DATA_HP_IV + j)
  return { hp: v[0], atk: v[1], def: v[2], spe: v[3], spa: v[4], spd: v[5] };
};

const trainers = {};
for (const [k, t] of Object.entries(trainerTable)) {
  if (k === "TRAINER_NONE") continue;
  const partyName = Object.values(t.party ?? {})[0];
  const flags = flagList(t.partyFlags);
  if (!(flags.includes("F_TRAINER_PARTY_HELD_ITEM") && flags.includes("F_TRAINER_PARTY_CUSTOM_MOVESET"))) {
    warnings.push(`${k}: party flags ${t.partyFlags}, not item + custom moves; levels may be absolute`);
  }
  const party = (parties[partyName] ?? []).map((p) => {
    const sp = species[p.species];
    const spread = spreads[p.spread ?? "SPREAD_0_IV_EV"];
    if (!spread) warnings.push(`${k}: unknown spread ${p.spread}`);
    const abilityNum = num(p.ability ?? 0);
    const slot = abilityNum < 3 ? sp?.abilities[abilityNum] : null;
    const movesRaw = (Array.isArray(p.moves) ? p.moves : p.moves ? [p.moves] : []).map((mv) => {
      if (moves[mv]) return mv;
      // Not a move constant (a typo in the source): the game uses its number as a move id.
      const byId = moveById[num(mv)];
      warnings.push(`${k}: ${mv} in a move slot; the game reads it as ${byId}`);
      return byId;
    });
    return {
      species: p.species,
      // Offset from the highest level in the player's party, clamped to 1–100 (CreateNPCTrainerParty).
      levelOffset: num(p.lvl),
      item: p.heldItem && p.heldItem !== "ITEM_NONE" ? p.heldItem : null,
      abilityNum,
      ability: slot ?? sp?.abilities[0] ?? "ABILITY_NONE",
      nature: natures[spread?.nature] ?? null,
      ivs: stat6(spread?.IVs),
      // Applied only on Hard difficulty and above.
      evs: stat6(spread?.EVs),
      spread: p.spread ?? "SPREAD_0_IV_EV",
      // Empty when the source lists no moves: the game then gives the Pokémon none (all MOVE_NONE).
      moves: movesRaw.filter((m) => m !== "MOVE_NONE"),
    };
  });
  trainers[k] = {
    id: num(k),
    name: str(t.trainerName),
    class: str(trainerClassNames[t.trainerClass] ?? t.trainerClass),
    double: t.doubleBattle === "TRUE",
    aiFlags: flagList(t.aiFlags),
    items: (Array.isArray(t.items) ? t.items : []).filter((i) => i !== "ITEM_NONE"),
    party,
  };
}

// ---------- Type chart ----------

{
  const src = loadC(join(SRC, "src/battle_util.c"), defines);
  const chartRows = (name) => {
    const m = src.match(new RegExp(name + "\\[[^\\]]*\\]\\[[^\\]]*\\]\\s*=\\s*\\{([\\s\\S]*?)\\n\\};"));
    return [...m[1].matchAll(/\{([^}]*)\}/g)].map((r) => [...r[1].matchAll(/X\(([\d.]+)\)/g)].map((x) => Number(x[1])));
  };
  const rows = chartRows("sTypeEffectivenessTable");
  // Inverse battles (B_FLAG_INVERSE_BATTLE): GetTypeModifier reads this table instead.
  const inverseRows = chartRows("sInverseTypeEffectivenessTable");
  const typeConsts = [...defines.values.keys()]
    .filter((n) => /^TYPE_[A-Z]+$/.test(n) && n !== "TYPE_NONE")
    .map((n) => [n, num(n)])
    .filter(([, v]) => v < rows.length)
    .sort((a, b) => a[1] - b[1]);
  var typeChart = {}, inverseTypeChart = {};
  for (const [atk, ai] of typeConsts) {
    typeChart[title(atk, "TYPE_")] = Object.fromEntries(
      typeConsts.map(([def, di]) => [title(def, "TYPE_"), rows[ai][di]]),
    );
    inverseTypeChart[title(atk, "TYPE_")] = Object.fromEntries(
      typeConsts.map(([def, di]) => [title(def, "TYPE_"), inverseRows[ai][di]]),
    );
  }

  // gNaturalGiftTable: {type, power} per berry, keyed by ITEM_TO_BERRY(item).
  const ng = src.match(/gNaturalGiftTable\[\]\s*=\s*\{([\s\S]*?)\n\};/);
  let n = 0;
  for (const e of ng[1].matchAll(/\[ITEM_TO_BERRY\((ITEM_\w+)\)\]\s*=\s*\{(TYPE_\w+),\s*(\d+)\}/g)) {
    if (!items[e[1]]) { console.warn("Natural Gift: unknown item", e[1]); continue; }
    items[e[1]].naturalGift = { type: title(e[2], "TYPE_"), power: Number(e[3]) };
    n++;
  }
  console.log("Natural Gift berries:", n);
}

// ---------- Natures and types ----------

const natureStats = (() => {
  const src = loadC(join(SRC, "src/pokemon.c"), defines);
  const m = src.match(/gNatureStatTable\[[^\]]*\]\[[^\]]*\]\s*=\s*\{([\s\S]*?)\n\};/);
  const rows = parseTables("t[] = {" + m[1] + "};").t;
  return Object.fromEntries(Object.entries(rows).map(([k, v]) => [natures[k], v.map((x) => Number(x.replace("+", "")))]));
})();
const typeNames = [];
for (const n of defines.values.keys()) {
  if (/^TYPE_[A-Z]+$/.test(n) && n !== "TYPE_NONE") {
    const v = num(n);
    if (v < 32) typeNames[v] = title(n, "TYPE_");
  }
}

// ---------- Write ----------

const commit = readFileSync(join(SRC, "COMMIT"), "utf8").trim();
mkdirSync(OUT, { recursive: true });
const write = (name, data) => writeFileSync(join(OUT, name), JSON.stringify(data, null, 1) + "\n");
write("meta.json", {
  source: "https://github.com/BuffelSaft/pokeemerald",
  commit,
  variant: vanilla ? "vanilla" : "rebalanced",
  // In id order. natureStats: [Atk, Def, Spe, SpA, SpD] each +1 / -1 / 0 (gNatureStatTable).
  natures: Object.values(natures),
  natureStats,
  // Type names in id order (TYPE_NORMAL = 0 ...), for item params that hold a type id.
  types: typeNames,
});
write("species.json", species);
write("moves.json", moves);
write("abilities.json", abilities);
write("items.json", items);
write("learnsets.json", learnsets);
write("trainers.json", trainers);
write("typechart.json", typeChart);
write("typechart-inverse.json", inverseTypeChart);

// Trainers by area, in walking order (from the map files; see scripts/lib/walk-order.mjs).
if (existsSync(join(SRC, "data/maps/map_groups.json"))) {
  const { areas, unplaced } = buildAreas(SRC, trainers);
  write("areas.json", areas);
  console.log(`areas ${areas.length} (${areas.reduce((n, a) => n + a.spots.length, 0)} trainer spots)` +
    (unplaced.length ? `; no spot found for ${unplaced.join(", ")}` : ""));
} else {
  warnings.push("no map files (run npm run data:download): areas.json is empty, so no walking order");
  write("areas.json", []);
}

// Numeric constants the AI port uses (status bits, side/field flags, AI flags, battle config...).
for (const h of ["include/battle.h", "include/battle_ai_util.h", "include/battle_ai_main.h"]) {
  if (existsSync(join(SRC, h))) loadC(join(SRC, h), defines);
}
// NUM_STATS lives in include/pokemon.h (not downloaded): the six stats STAT_HP..STAT_SPDEF.
if (!defines.values.has("NUM_STATS")) defines.values.set("NUM_STATS", "(STAT_SPDEF + 1)");
{
  const prefixes = /^(ITEM[0-9]+_|STATUS1_|STATUS2_|STATUS3_|STATUS4_|SIDE_STATUS_|STATUS_FIELD_|B_WEATHER_|WEATHER_|BATTLE_TYPE_|AI_|MOVE_POWER_|MOVE_TARGET_|MOVE_RESULT_|STAT_|NUM_|MAX_|B_|GEN_|BIT_|HITMARKER_|RESOURCE_FLAG_|FLAG_|SPLIT_|TYPE_|NATURE_|PARTY_SIZE|DEFAULT_STAT_STAGE|MIN_STAT_STAGE|MAX_STAT_STAGE|MON_|BATTLE_RUN|SPECIES_EGG)/;
  const constants = {};
  for (const name of [...defines.values.keys()].sort()) {
    if (!prefixes.test(name)) continue;
    const v = defines.eval(name);
    if (Number.isFinite(v)) constants[name] = v;
  }
  // Item effects (src/data/pokemon/item_effects.h): gItemEffectTable, indexed from ITEM_POTION, as byte arrays.
  const effPath = join(SRC, "src/data/pokemon/item_effects.h");
  if (existsSync(effPath)) {
    const tables = parseTables(loadC(effPath, defines));
    const table = tables.gItemEffectTable ?? {};
    let count = 0;
    for (const [key, arrName] of Object.entries(table)) {
      const item = key.split("-")[0].trim();
      const bytes = tables[String(arrName).trim()];
      if (!items[item] || !bytes) continue;
      const len = Math.max(0, ...Object.keys(bytes).map((k) => num(k) + 1));
      const arr = new Array(len).fill(0);
      for (const [k, v] of Object.entries(bytes)) arr[num(k)] = num(v) & 0xff;
      items[item].effect = arr;
      count++;
    }
    write("items.json", items);
    console.log("item effects", count);
  }
  write("constants.json", constants);
  console.log("constants", Object.keys(constants).length);
}

const count = (o) => Object.keys(o).length;
console.log(
  `${vanilla ? "vanilla" : "rebalanced"} → ${OUT}\n` +
    `species ${count(species)}, moves ${count(moves)}, abilities ${count(abilities)}, items ${count(items)}, ` +
    `learnsets ${count(learnsets)}, trainers ${count(trainers)} (${Object.values(trainers).reduce((n, t) => n + t.party.length, 0)} mons)`,
);
for (const w of warnings.slice(0, 20)) console.warn("warn:", w);
if (warnings.length > 20) console.warn(`…and ${warnings.length - 20} more warnings`);
