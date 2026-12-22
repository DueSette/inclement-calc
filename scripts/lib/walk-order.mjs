// Trainers by area, in the order you walk into them.
//
// Reads the game's map files (data/maps/*/map.json and scripts.inc, data/layouts/*/map.bin) and:
//  1. finds each trainer's spot: the object (or trigger tile) whose script starts the battle;
//  2. splits the maps into areas: maps of one map section joined by warps or edges. A building's door
//     is a cut, so a gym or a house with trainers is an area of its own, apart from its town or route;
//  3. walks each area from its entrance over the passable tiles (and through its warps), and orders the
//     trainers by how far that is. The entrance is the side you come from first in the story (STORY below);
//     an area with one way in needs no guess.
// Facts only: the map grid, the event positions and which trainer each script fights.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** Map sections in the order the story reaches them: it picks which side of a route or cave is its way in. */
const STORY = [
  "LITTLEROOT_TOWN", "ROUTE_101", "OLDALE_TOWN", "ROUTE_103", "ROUTE_102", "PETALBURG_CITY", "ROUTE_104",
  "PETALBURG_WOODS", "RUSTBORO_CITY", "ROUTE_116", "RUSTURF_TUNNEL", "DEWFORD_TOWN", "ROUTE_106", "GRANITE_CAVE",
  "ROUTE_107", "ROUTE_108", "ABANDONED_SHIP", "ROUTE_109", "SLATEPORT_CITY", "ROUTE_110", "MAUVILLE_CITY", "ROUTE_117",
  "VERDANTURF_TOWN", "ROUTE_111", "ROUTE_112", "FIERY_PATH", "ROUTE_113", "FALLARBOR_TOWN", "ROUTE_114", "METEOR_FALLS",
  "ROUTE_115", "MT_CHIMNEY", "JAGGED_PASS", "LAVARIDGE_TOWN", "ROUTE_105", "ROUTE_118", "ROUTE_119", "FORTREE_CITY",
  "ROUTE_120", "ROUTE_121", "SAFARI_ZONE", "ROUTE_122", "MT_PYRE", "ROUTE_123", "LILYCOVE_CITY", "MAGMA_HIDEOUT",
  "AQUA_HIDEOUT", "ROUTE_124", "MOSSDEEP_CITY", "ROUTE_125", "SHOAL_CAVE", "ROUTE_127", "ROUTE_128",
  "SEAFLOOR_CAVERN", "ROUTE_126", "SOOTOPOLIS_CITY", "CAVE_OF_ORIGIN", "ROUTE_129", "ROUTE_130", "ROUTE_131",
  "PACIFIDLOG_TOWN", "ROUTE_132", "ROUTE_133", "ROUTE_134", "EVER_GRANDE_CITY", "VICTORY_ROAD",
].map((s) => "MAPSEC_" + s);
const storyIndex = (mapsec) => { const i = STORY.indexOf(mapsec); return i < 0 ? Infinity : i; };

const OUTDOOR_TOWN = new Set(["MAP_TYPE_TOWN", "MAP_TYPE_CITY"]);
const isOutdoor = (m) => OUTDOOR_TOWN.has(m.map_type) || /^Route\d+$/.test(m.name);

/** "MAPSEC_MT_CHIMNEY" → "Mt. Chimney"; "RustboroCity_Gym" → "Rustboro City Gym". */
const titleWords = (s) => s.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase()).replace(/\bMt\b/g, "Mt.").replace(/\bSs\b/g, "S.S.");
const mapsecTitle = (sec) => titleWords(sec.replace(/^MAPSEC_/, "").replace(/_/g, " "));
const mapTitle = (name) => name.replace(/_/g, " ").replace(/([a-z])([A-Z0-9])/g, "$1 $2").replace(/([0-9])([A-Z])(?![A-Z0-9 ]|$)/g, "$1 $2")
  .replace(/\bMt Pyre\b/, "Mt. Pyre").replace(/\bSS Tidal\b/i, "S.S. Tidal").replace(/\bRoute(\d)/, "Route $1");

/** Labels of a scripts.inc: name → its lines (up to the next label). */
function scriptLabels(text) {
  const labels = new Map();
  let cur = null;
  for (const raw of text.split("\n")) {
    const m = /^([A-Za-z0-9_]+):{1,2}/.exec(raw);
    if (m) { cur = []; labels.set(m[1], cur); continue; }
    if (cur) cur.push(raw);
  }
  return labels;
}

/** The trainers a script fights: its own trainerbattle lines, then those of the labels it jumps to (same file). */
function scriptTrainers(labels, label, seen = new Set()) {
  if (!label || seen.has(label) || !labels.has(label)) return [];
  seen.add(label);
  const own = [], jumps = [];
  for (const line of labels.get(label)) {
    const t = /^\s*trainerbattle\w*\s+(?:TRAINER_BATTLE_\w+\s*,\s*)?(TRAINER_[A-Z0-9_]+)/.exec(line);
    if (t) own.push(t[1]);
    const j = /^\s*(?:goto|call|case)\w*\s+(?:.*,\s*)?([A-Za-z0-9_]+)\s*$/.exec(line);
    // Rematches come later in the game (the rival's Lilycove team met again on Route 103, Wallace's post-game teams).
    if (j && !/Rematch/i.test(j[1])) jumps.push(j[1]);
  }
  for (const j of jumps) own.push(...scriptTrainers(labels, j, seen));
  return [...new Set(own)];
}

/**
 * @param {string} src data-source/inclement
 * @param {Record<string, {party: unknown[]}>} trainers the built trainers (only those with a team are listed)
 * @returns {{ areas: {name: string, spots: string[][]}[], unplaced: string[] }}
 *   spots: in walking order; each spot is the trainer ids that can stand there (a rival's three versions, say).
 */
export function buildAreas(src, trainers) {
  const groups = JSON.parse(readFileSync(join(src, "data/maps/map_groups.json"), "utf8"));
  const layouts = new Map(JSON.parse(readFileSync(join(src, "data/layouts/layouts.json"), "utf8")).layouts
    .filter((l) => l.blockdata_filepath).map((l) => [l.id, l]));

  // Script labels are global: a map's events can use a script written in another map's file.
  const names = groups.group_order.flatMap((g) => groups[g]);
  const fileLabels = new Map(), labels = new Map();
  for (const name of names) {
    const scriptPath = join(src, `data/maps/${name}/scripts.inc`);
    const own = scriptLabels(existsSync(scriptPath) ? readFileSync(scriptPath, "utf8") : "");
    fileLabels.set(name, own);
    for (const [k, v] of own) labels.set(k, v);
  }

  /** id → map: its json, grid and trainer spots. */
  const maps = new Map();
  const order = [];
  for (const name of names) {
    const j = JSON.parse(readFileSync(join(src, `data/maps/${name}/map.json`), "utf8"));
    const lay = layouts.get(j.layout);
    const binPath = lay && join(src, lay.blockdata_filepath);
    if (!lay || !existsSync(binPath)) continue;
    const bin = readFileSync(binPath);
    const w = lay.width, h = lay.height;
    const pass = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) pass[i] = ((bin.readUInt16LE(i * 2) >> 10) & 3) === 0 ? 1 : 0;
    for (const wp of j.warp_events ?? []) if (wp.x < w && wp.y < h) pass[wp.y * w + wp.x] = 1;
    const spots = [];
    const placed = new Set();
    const events = [...(j.object_events ?? []), ...(j.coord_events ?? []), ...(j.bg_events ?? [])];
    for (const e of events) {
      const ids = scriptTrainers(labels, e.script).filter((t) => !placed.has(t) && trainers[t]?.party?.length);
      ids.forEach((t) => placed.add(t));
      // One spot per battle: a rival's versions (May or Brendan, by your starter) share it; trainers fought one
      // after another (the Winstrates, the Museum's grunts then Archie) get a spot each, in script order.
      const battles = new Map();
      for (const t of ids) {
        const key = t.replace(/^TRAINER_(MAY|BRENDAN)_/, "TRAINER_RIVAL_").replace(/_(TREECKO|TORCHIC|MUDKIP)$/, "");
        if (!battles.has(key)) battles.set(key, []);
        battles.get(key).push(t);
      }
      for (const group of battles.values()) spots.push({ x: e.x, y: e.y, ids: group });
    }
    // Battles no event's script leads to start as you enter (the map's own scripts: the Champion, the Space
    // Center's three grunts): they stand at the map's way in.
    const loose = [];
    const own = fileLabels.get(name);
    // Labels a rematch leads to (the Elite Four's post-game teams, the rival met again): not this visit.
    const rematch = new Set();
    const follow = (label) => {
      if (rematch.has(label) || !own.has(label)) return;
      rematch.add(label);
      for (const line of own.get(label)) {
        const jl = /^\s*(?:goto|call|case)\w*\s+(?:.*,\s*)?([A-Za-z0-9_]+)\s*$/.exec(line)?.[1];
        if (jl) follow(jl);
      }
    };
    for (const label of own.keys()) if (/Rematch/i.test(label)) follow(label);
    for (const [label, lines] of own) for (const line of rematch.has(label) ? [] : lines) {
      const t = /^\s*trainerbattle\w*\s+(?:TRAINER_BATTLE_\w+\s*,\s*)?(TRAINER_[A-Z0-9_]+)/.exec(line)?.[1];
      if (!t || placed.has(t) || loose.includes(t) || !trainers[t]?.party?.length) continue;
      loose.push(t);
    }
    const door = j.warp_events?.[0];
    // Versions of one battle (WALLACE, WALLACE_LEGENDS...) share a spot; separate trainers get one each.
    if (door) for (const t of loose) {
      placed.add(t);
      const same = spots.find((s) => s.door && s.ids.some((o) => t.startsWith(o + "_") || o.startsWith(t + "_")));
      if (same) same.ids.push(t); else spots.push({ x: door.x, y: door.y, ids: [t], door: true });
    }
    const m = { ...j, w, h, pass, spots, loose: loose.filter((t) => !placed.has(t)) };
    maps.set(j.id, m);
    order.push(m);
  }

  // Edges between maps: warps (to the destination warp's tile) and map edges (connections).
  /** map id → [{from: tile index, to: map id, at: tile index}] */
  const links = new Map(order.map((m) => [m.id, []]));
  for (const m of order) {
    for (const wp of m.warp_events ?? []) {
      const d = maps.get(wp.dest_map);
      const dw = d?.warp_events?.[wp.dest_warp_id];
      if (!d || !dw) continue;
      links.get(m.id).push({ from: wp.y * m.w + wp.x, to: d.id, at: dw.y * d.w + dw.x });
    }
    for (const c of Array.isArray(m.connections) ? m.connections : []) {
      const d = maps.get(c.map);
      if (!d) continue;
      const o = +c.offset || 0;
      const add = (x, y, dx, dy) => {
        if (x < 0 || y < 0 || x >= m.w || y >= m.h || dx < 0 || dy < 0 || dx >= d.w || dy >= d.h) return;
        links.get(m.id).push({ from: y * m.w + x, to: d.id, at: dy * d.w + dx });
      };
      if (c.direction === "up") for (let x = 0; x < m.w; x++) add(x, 0, x - o, d.h - 1);
      else if (c.direction === "down") for (let x = 0; x < m.w; x++) add(x, m.h - 1, x - o, 0);
      else if (c.direction === "left") for (let y = 0; y < m.h; y++) add(0, y, d.w - 1, y - o);
      else if (c.direction === "right") for (let y = 0; y < m.h; y++) add(m.w - 1, y, 0, y - o);
    }
  }

  // Areas: same map section, joined by links, except a door between a town/route and a building.
  // Two buildings are two areas too (the Trick House's puzzles, done at different times), but one building's
  // floors and rooms are one: compare names without the floor or room part.
  const stem = (m) => m.name.startsWith("SSTidal") ? "SSTidal"
    : m.name.replace(/_(B?\d+F|\d+R|[A-Za-z]*Room\d*|Hall\w*)$/, "");
  const joined = (a, b) => a.region_map_section === b.region_map_section && isOutdoor(a) === isOutdoor(b)
    && (a.map_type !== "MAP_TYPE_INDOOR" || b.map_type !== "MAP_TYPE_INDOOR" || stem(a) === stem(b));
  const areaOf = new Map();
  const comps = [];
  for (const m of order) {
    if (areaOf.has(m.id)) continue;
    const comp = [m];
    areaOf.set(m.id, comp);
    for (let i = 0; i < comp.length; i++) {
      const a = comp[i];
      const near = [...links.get(a.id).map((l) => maps.get(l.to)),
        ...order.filter((b) => links.get(b.id).some((l) => l.to === a.id))];
      for (const b of near) if (!areaOf.has(b.id) && joined(a, b)) { areaOf.set(b.id, comp); comp.push(b); }
    }
    comps.push(comp);
  }

  const secComps = new Map();
  for (const c of comps) secComps.set(c[0].region_map_section, (secComps.get(c[0].region_map_section) ?? 0) + 1);

  const areas = [];
  const unplaced = [];
  for (const comp of comps) {
    const spotsIn = comp.flatMap((m) => m.spots.map((s) => ({ ...s, map: m })));
    comp.forEach((m) => unplaced.push(...m.loose));
    // The Battle Frontier's trainers are drawn at random: no order to give.
    if (!spotsIn.length || comp[0].region_map_section === "MAPSEC_BATTLE_FRONTIER" || comp[0].name.startsWith("Battle")) continue;
    const inComp = new Set(comp.map((m) => m.id));

    // Ways in: links from maps outside the area. Keep the ones from the earliest map section in the story.
    const ways = [];
    for (const b of order) {
      if (inComp.has(b.id)) continue;
      for (const l of links.get(b.id)) if (inComp.has(l.to)) ways.push({ map: l.to, at: l.at, from: storyIndex(b.region_map_section) });
    }
    const first = Math.min(...ways.map((w) => w.from));
    const starts = ways.length ? ways.filter((w) => w.from === first) : [];
    if (!starts.length) { // No way in from outside (reached by a script): start from its first warp.
      const m = comp[0], wp = m.warp_events?.[0];
      starts.push({ map: m.id, at: wp ? wp.y * m.w + wp.x : 0 });
    }

    // Breadth-first walk over the area's passable tiles and its own links.
    const dist = new Map(comp.map((m) => [m.id, new Int32Array(m.w * m.h).fill(-1)]));
    const queue = [];
    for (const s of starts) { const d = dist.get(s.map); if (d[s.at] < 0) { d[s.at] = 0; queue.push([s.map, s.at]); } }
    const linkAt = new Map(comp.map((m) => [m.id, new Map()]));
    for (const m of comp) for (const l of links.get(m.id)) if (inComp.has(l.to)) {
      const lm = linkAt.get(m.id);
      if (!lm.has(l.from)) lm.set(l.from, []);
      lm.get(l.from).push(l);
    }
    for (let qi = 0; qi < queue.length; qi++) {
      const [id, at] = queue[qi];
      const m = maps.get(id), d = dist.get(id), here = d[at];
      const x = at % m.w, y = (at / m.w) | 0;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= m.w || ny >= m.h) continue;
        const n = ny * m.w + nx;
        if (m.pass[n] && d[n] < 0) { d[n] = here + 1; queue.push([id, n]); }
      }
      for (const l of linkAt.get(id).get(at) ?? []) {
        const dd = dist.get(l.to);
        if (dd[l.at] < 0) { dd[l.at] = here + 1; queue.push([l.to, l.at]); }
      }
    }

    // A trainer stands on its own tile (not passable to us, it holds a person): the nearest reached tile around it.
    const reach = (s) => {
      const d = dist.get(s.map.id);
      let best = Infinity;
      for (let r = 0; r <= 3 && best === Infinity; r++)
        for (let dx = -r; dx <= r; dx++) for (const dy of [r - Math.abs(dx), -(r - Math.abs(dx))]) {
          const x = s.x + dx, y = s.y + dy;
          if (x < 0 || y < 0 || x >= s.map.w || y >= s.map.h) continue;
          const v = d[y * s.map.w + x];
          if (v >= 0) best = Math.min(best, v + r);
        }
      return best;
    };
    const mapRank = new Map(comp.map((m, i) => [m.id, i]));
    // A gym's leader waits at the end however short the way looks (ice, warps and hidden trainers aside).
    const boss = (s) => s.ids.some((t) => /^(Leader|Elite Four|Champion)$/i.test(trainers[t]?.class ?? "")) ? 1 : 0;
    const ordered = spotsIn.map((s) => ({ s, d: reach(s) }))
      .sort((a, b) => boss(a.s) - boss(b.s) || a.d - b.d || mapRank.get(a.s.map.id) - mapRank.get(b.s.map.id) || a.s.y - b.s.y || a.s.x - b.s.x);

    const sec = comp[0].region_map_section;
    // A building in a town or on a route is named after itself (Rustboro City Gym); anything else after its section.
    const building = comp.every((m) => m.map_type === "MAP_TYPE_INDOOR") && secComps.get(sec) > 1 ? stem(comp[0]) : null;
    const name = !building ? mapsecTitle(sec)
      : building === "EverGrandeCity" ? "Pokémon League"
      : building === "SSTidal" ? "S.S. Tidal"
      : mapTitle(building).replace(/\bPokemon\b/g, "Pokémon");
    // One trainer on two floors (Lavaridge Gym's sand trainers use the same scripts): only where you meet it first.
    const met = new Set();
    const spots = ordered.map((o) => o.s.ids.filter((t) => !met.has(t) && met.add(t))).filter((ids) => ids.length);
    areas.push({ name, spots });
  }

  return { areas, unplaced: [...new Set(unplaced)] };
}
