import { moveEffects } from "./moveEffects";
import { Fragment, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import {
  abilities,
  areas,
  items,
  meta,
  moves,
  species,
  trainerMonLevel,
  trainerSpot,
  trainers,
  type Stats,
  type TrainerMon,
} from "./data/inclement.ts";
import { battleSpeed, calculateDamage, type DamageResult } from "./engine/damage.ts";
import { koSummary, listText } from "./engine/ko.ts";
import { entryHazardDamage } from "./engine/hazards.ts";
import { endOfTurn } from "./engine/residual.ts";
import { calcStats } from "./engine/stats.ts";
import { AiPanel } from "./AiPanel.tsx";
import { InfoButton } from "./InfoPanel.tsx";
import { FieldScene } from "./FieldScene.tsx";
import { BoxPanel, Sprite, PARTY_SIZE, loadBox, newId, plannedOf, saveBox, type BoxEntry, type DefenseScore } from "./BoxPanel.tsx";
import type { ImportedMon } from "./sets.ts";
import { decodeHandoff, handoffFromHash, type DecodedHandoff } from "./handoff.ts";
import { Segmented, Toggle, clamp, speciesLabel } from "./ui.tsx";
import type { Battle, Battler, Field, MoveContext, Side, Status, Terrain, WeatherKind, WeatherSource } from "./engine/battle.ts";

// ---------- Option lists ----------

const speciesOptions = Object.keys(species)
  .map((k) => ({ value: k, label: speciesLabel(k) }))
  .sort((a, b) => a.label.localeCompare(b.label));
const moveOptions = Object.keys(moves)
  .filter((k) => k !== "MOVE_NONE")
  .map((k) => ({ value: k, label: moves[k].name }))
  .sort((a, b) => a.label.localeCompare(b.label));
const itemOptions = Object.keys(items)
  .filter((k) => items[k].holdEffect || items[k].pocket === "POCKET_BERRIES")
  .map((k) => ({ value: k, label: items[k].name }))
  .sort((a, b) => a.label.localeCompare(b.label));
const abilityOptions = Object.keys(abilities)
  .filter((k) => k !== "ABILITY_NONE")
  .map((k) => ({ value: k, label: abilities[k].name }))
  .sort((a, b) => a.label.localeCompare(b.label));
// Nature effects from the game's table (order: Attack, Defense, Speed, Sp. Atk, Sp. Def; +1 = ×1.1, −1 = ×0.9).
const NATURE_STATS = ["atk", "def", "spe", "spa", "spd"] as const;
const SHORT: Record<string, string> = { atk: "Atk", def: "Def", spe: "Spe", spa: "SpA", spd: "SpD" };
function natureEffect(n: string): { up?: string; down?: string } {
  const mods = (meta.natureStats as Record<string, number[]>)[n] ?? [];
  return { up: NATURE_STATS[mods.indexOf(1)], down: NATURE_STATS[mods.indexOf(-1)] };
}
// Evolution lines: the whole family (first stage down to every branch), in order.
const prevo = new Map<string, string>();
for (const [k, sp] of Object.entries(species)) for (const to of sp.evolvesTo ?? []) if (!prevo.has(to)) prevo.set(to, k);
function evolutionLine(k: string): string[] {
  const seen = new Set<string>();
  let root = k;
  while (prevo.has(root) && !seen.has(root)) { seen.add(root); root = prevo.get(root)!; }
  const line: string[] = [];
  const queue = [root];
  while (queue.length) {
    const x = queue.shift()!;
    if (line.includes(x) || !species[x]) continue;
    line.push(x);
    queue.push(...(species[x].evolvesTo ?? []));
  }
  return line;
}

const natureOptions = (meta.natures as string[]).map((n) => {
  const { up, down } = natureEffect(n);
  return { value: n, label: up && down ? `${n} (+${SHORT[up]}, −${SHORT[down]})` : `${n} (neutral)` };
});
const trainerOptions = Object.keys(trainers)
  .filter((k) => trainers[k].party.length)
  .map((k) => ({ value: k, label: `${trainers[k].class} ${trainers[k].name} (${k.replace("TRAINER_", "")})` }))
  .sort((a, b) => a.label.localeCompare(b.label));

// Search words for each trainer: name, class and id, lower case. A query matches when every query word starts some word.
// Each team Pokémon gets its own words too, so typing a Pokémon finds the trainers who use it.
const searchWords = (text: string) => text.toLowerCase().split(/[^a-z0-9&é]+/).filter(Boolean);
const trainerSearch = trainerOptions.map((o) => {
  const t = trainers[o.value];
  const words = searchWords(`${t.name} ${t.class} ${o.value.replace("TRAINER_", "").replace(/_/g, " ")}`);
  const mons = [...new Set(t.party.map((m) => m.species))].map((sp) => ({ species: sp, words: searchWords(speciesLabel(sp)) }));
  return { ...o, name: t.name.toLowerCase(), words, mons };
});

/** area: set on an area's first trainer (the list shows the area's name above it); spot: its place on the way. */
type TrainerHit = (typeof trainerSearch)[number] & { hits?: string[]; area?: string; spot?: number };
const trainerByKey = new Map(trainerSearch.map((o) => [o.value, o]));
const areaSearch = areas.map((a) => ({ ...a, words: searchWords(a.name) }));

// ---------- Your rival's version ----------
// The rival has a team for each starter, and is May (you play Brendan) or Brendan (you play May). Ids end in YOUR
// starter: TRAINER_MAY_ROUTE_103_MUDKIP is the May you meet when you chose Mudkip (she has Treecko).
type Starter = "TREECKO" | "TORCHIC" | "MUDKIP";
type RivalPref = { rival?: "MAY" | "BRENDAN"; starter?: Starter };
const RIVAL_ID = /^TRAINER_(MAY|BRENDAN)_.+_(TREECKO|TORCHIC|MUDKIP)$/;
const STARTER_LINES: Record<Starter, RegExp> = {
  TREECKO: /^SPECIES_(TREECKO|GROVYLE|SCEPTILE)(_|$)/,
  TORCHIC: /^SPECIES_(TORCHIC|COMBUSKEN|BLAZIKEN)(_|$)/,
  MUDKIP: /^SPECIES_(MUDKIP|MARSHTOMP|SWAMPERT)(_|$)/,
};
const RIVAL_KEY = "inclement-calc.settings.rival";
const loadRivalPref = (): RivalPref => { try { return JSON.parse(localStorage.getItem(RIVAL_KEY) ?? "{}"); } catch { return {}; } };
/** Remember the version you chose (in the search, or from NuzDiary): the arrows and area lists follow it. */
function rememberRival(key: string) {
  const m = RIVAL_ID.exec(key);
  if (m) try { localStorage.setItem(RIVAL_KEY, JSON.stringify({ rival: m[1], starter: m[2] })); } catch { /* storage off */ }
}
/** Your starter: the one starter line in your box (none or several: unknown). */
function boxStarter(box: BoxEntry[]): Starter | undefined {
  const found = (Object.keys(STARTER_LINES) as Starter[]).filter((st) => box.some((e) => STARTER_LINES[st].test(e.setup.species)));
  return found.length === 1 ? found[0] : undefined;
}
/** A spot's trainers, yours first: the rival version for your starter (box first, else your last pick) and side. */
function yourVersionFirst(ids: string[], pref: RivalPref): string[] {
  if (ids.length < 2 || !ids.some((k) => RIVAL_ID.test(k))) return ids;
  const score = (k: string) => {
    const m = RIVAL_ID.exec(k);
    return m ? (m[2] === pref.starter ? 2 : 0) + (m[1] === pref.rival ? 1 : 0) : -1;
  };
  return [...ids].sort((a, b) => score(b) - score(a));
}

/** Areas the query names first, each area's trainers in walking order; then trainers by name, class or id;
 *  then trainers with a matching Pokémon in their team (hits: which ones). */
function findTrainers(query: string, pref: RivalPref = {}, limit = 150): TrainerHit[] {
  const q = searchWords(query);
  if (!q.length) return trainerSearch.slice(0, limit);
  const matches = (words: string[]) => q.every((w) => words.some((x) => x.startsWith(w)));
  const inAreas: TrainerHit[] = [];
  const whole = q.join(" ");
  for (const a of areaSearch.filter((a) => matches(a.words))
    .sort((x, y) => +(y.name.toLowerCase() === whole) - +(x.name.toLowerCase() === whole))) {
    let first = true;
    a.spots.forEach((ids, spot) => yourVersionFirst(ids, pref).forEach((k) => {
      const o = trainerByKey.get(k);
      if (!o) return;
      inAreas.push({ ...o, area: first ? a.name : undefined, spot: spot + 1 });
      first = false;
    }));
  }
  const listed = new Set(inAreas.map((o) => o.value));
  const byName = trainerSearch
    .filter((o) => !listed.has(o.value) && matches(o.words))
    // Best first: name is the query, name starts with it, then the rest alphabetically.
    .map((o) => ({ o, rank: o.name === q.join(" ") ? 0 : o.name.startsWith(q[0]) ? 1 : 2 }))
    .sort((a, b) => a.rank - b.rank || a.o.label.localeCompare(b.o.label))
    .map((x) => x.o);
  const named = new Set(byName.map((o) => o.value));
  const byMon: TrainerHit[] = [];
  for (const o of trainerSearch) {
    if (named.has(o.value) || listed.has(o.value)) continue;
    const hits = o.mons.filter((m) => matches(m.words)).map((m) => m.species);
    if (hits.length) byMon.push({ ...o, hits });
  }
  return [...inAreas, ...byName, ...byMon].slice(0, limit);
}

/** The trainers before and after this one on the way through its area (none at either end, or outside any area). */
function trainerNeighbours(key: string, pref: RivalPref = {}) {
  const at = trainerSpot[key];
  if (!at) return null;
  const a = areas[at.area];
  const pick = (spot: number) => a.spots[spot] && yourVersionFirst(a.spots[spot], pref).find((k) => trainerByKey.has(k));
  return { area: a.name, spot: at.spot, count: a.spots.length, prev: pick(at.spot - 1), next: pick(at.spot + 1) };
}

function TrainerSearch({ value, onChange, placeholder, rival }: {
  value: string; onChange: (k: string) => void; placeholder?: string;
  /** Your rival version, listed first at its spot. */
  rival?: RivalPref;
}) {
  const [query, setQuery] = useState<string | null>(null); // null = not searching: show the chosen trainer
  const [hi, setHi] = useState(0);
  const results = query === null ? [] : findTrainers(query, rival);
  const current = trainerOptions.find((o) => o.value === value)?.label ?? "";
  const pick = (k: string) => { onChange(k); setQuery(null); (document.activeElement as HTMLElement | null)?.blur(); };
  return (
    <div className="trainer-search">
      <input className="wide" placeholder={placeholder ?? "Search trainers: name, class, id, area or a Pokémon they use"} value={query ?? current}
        onFocus={(e) => { setQuery(""); setHi(0); e.target.select(); }}
        onBlur={() => setQuery(null)}
        onChange={(e) => { setQuery(e.target.value); setHi(0); }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") { e.preventDefault(); setHi((h) => Math.min(h + 1, results.length - 1)); }
          else if (e.key === "ArrowUp") { e.preventDefault(); setHi((h) => Math.max(h - 1, 0)); }
          else if (e.key === "Enter" && results[hi]) pick(results[hi].value);
          else if (e.key === "Escape") { setQuery(null); (e.target as HTMLInputElement).blur(); }
        }} />
      {query !== null && (
        <ul className="trainer-results">
          {results.length ? results.map((o, i) => (
            <Fragment key={o.value}>
            {o.area && <li className="trainer-area-head">{o.area} <span className="muted">· in walking order</span></li>}
            <li className={i === hi ? "hi" : ""} onMouseEnter={() => setHi(i)}
              onMouseDown={(e) => { e.preventDefault(); pick(o.value); }}>
              <span>{o.spot !== undefined && <span className="trainer-spot">{o.spot}.</span>}{o.label}</span>
              {o.hits && (
                <span className="trainer-hit" title="Has this Pokémon in the team">
                  {o.hits.map((sp) => (
                    <span key={sp} className="trainer-hit-mon"><Sprite species={sp} />{speciesLabel(sp)}</span>
                  ))}
                </span>
              )}
            </li>
            </Fragment>
          )) : <li className="muted">No trainer matches</li>}
        </ul>
      )}
    </div>
  );
}

const STATS: (keyof Stats)[] = ["hp", "atk", "def", "spa", "spd", "spe"];
const STAT_LABEL: Record<keyof Stats, string> = { hp: "HP", atk: "Attack", def: "Defense", spa: "Sp. Atk", spd: "Sp. Def", spe: "Speed" };
const STAGE_STATS = ["atk", "def", "spa", "spd", "spe"] as const;
const STAGES = [6, 5, 4, 3, 2, 1, 0, -1, -2, -3, -4, -5, -6];
const IV31: Stats = { hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 31 };
const EV0: Stats = { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 };
const STATUS_LABEL: Record<Status, string> = {
  none: "Healthy", brn: "Burned", par: "Paralyzed", psn: "Poisoned", tox: "Badly poisoned", slp: "Asleep", frz: "Frozen",
};

// ---------- One Pokémon's setup ----------

export interface Setup {
  species: string;
  level: number;
  nature: string;
  ability: string;
  item: string;
  ivs: Stats;
  evs: Stats;
  hpPercent: number;
  status: Status;
  stages: Record<(typeof STAGE_STATS)[number], number>;
  moves: string[];
  focusEnergy: boolean;
  /** Item used up / knocked off, ability suppressed (Gastro Acid, Neutralizing Gas...): kept but not counted. */
  itemOff?: boolean;
  abilityOff?: boolean;
  /** The ability before Mega Evolving, to put back on Revert. */
  baseAbility?: string;
  /** Per move slot: count it as a critical hit. */
  crits?: boolean[];
  /** Per move slot, for 2–5 hit moves: how many hits to count (unset: the game's odds). */
  hitCounts?: (number | null)[];
  /** Move it is locked into by Encore (the AI uses this; other moves show as locked). */
  encore?: string;
  /** Move it can't use: Disable or Cursed Body (the game holds one at a time; the AI uses this). */
  disabled?: string;
  /** End-of-turn damage only. Optional so older saved setups still load. */
  leechSeeded?: boolean;
  ingrain?: boolean;
  aquaRing?: boolean;
  cursed?: boolean;
  /** Counter, Mirror Coat, Metal Burst, Bide: damage this Pokémon took. */
  damageTaken: number;
  /** Beat Up: party members that can hit (the trainer's party when loaded from a trainer). */
  party?: string[];
  /** Set when it came from your saved Pokémon: build edits save back to that entry. */
  boxId?: string;
}

/** The build without battle state, as saved in the box. */
function buildOf(s: Setup): Setup {
  return { ...s, hpPercent: 100, status: "none", stages: { atk: 0, def: 0, spa: 0, spd: 0, spe: 0 }, damageTaken: 0,
    focusEnergy: false, leechSeeded: undefined, cursed: undefined, boxId: undefined };
}

function fromImported(m: ImportedMon): Setup {
  return { ...defaultSetup(m.species, m.moves), level: m.level, nature: m.nature, ability: m.ability, item: m.item, ivs: { ...m.ivs }, evs: { ...m.evs } };
}

function defaultSetup(sp: string, moveList: string[] = []): Setup {
  const m = [...moveList];
  while (m.length < 4) m.push("");
  return {
    species: sp,
    level: 50,
    nature: "Hardy",
    ability: species[sp].abilities[0] ?? "ABILITY_NONE",
    item: "",
    ivs: { ...IV31 },
    evs: { ...EV0 },
    hpPercent: 100,
    status: "none",
    stages: { atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
    moves: m.slice(0, 4),
    focusEnergy: false,
    damageTaken: 0,
  };
}

/** A trainer's Pokémon as built for the fight. With a partner (two-trainer battle) each brings at most 3
 * (CreateNPCTrainerParty), the partner's from index `split` on. */
function buildEnemyParty(trainer: string, partner: string | undefined, playerLevel: number, evsOn: boolean): { party: Setup[]; split?: number } {
  const own = (k: string, max: number) => trainers[k].party.slice(0, max).map((m) => fromTrainerMon(m, playerLevel, evsOn, trainers[k].party));
  if (!partner) return { party: own(trainer, 6) };
  const a = own(trainer, 3);
  return { party: [...a, ...own(partner, 3)], split: a.length };
}

function fromTrainerMon(mon: TrainerMon, playerLevel: number, evsOn: boolean, party: TrainerMon[]): Setup {
  return {
    ...defaultSetup(mon.species, mon.moves),
    level: trainerMonLevel(mon, playerLevel),
    nature: mon.nature ?? "Hardy",
    ability: mon.ability,
    item: mon.item ?? "",
    ivs: { ...mon.ivs },
    // The spread's EVs, unless trainer EVs are off (the game leaves them out on Normal difficulty).
    evs: evsOn ? { ...mon.evs } : { ...EV0 },
    party: party.map((p) => p.species),
  };
}

function toBattler(s: Setup): Battler {
  const stats = calcStats(s.species, s.level, s.ivs, s.evs, s.nature);
  return {
    species: s.species,
    level: s.level,
    stats,
    hp: Math.max(1, Math.floor((stats.hp * s.hpPercent) / 100)),
    ability: s.abilityOff ? "ABILITY_NONE" : s.ability,
    item: s.itemOff ? null : s.item || null,
    status: s.status,
    stages: s.stages,
    ivs: s.ivs,
    focusEnergy: s.focusEnergy,
    leechSeeded: s.leechSeeded,
    rooted: s.ingrain,
    aquaRing: s.aquaRing,
    cursed: s.cursed,
  };
}

/** What a seeded Pokémon's Leech Seed gives the one that seeded it (none when it has Magic Guard or isn't seeded). */
function seedFrom(seeded: Setup): Battler["leechFrom"] {
  if (!seeded.leechSeeded) return undefined;
  const b = toBattler(seeded);
  if (b.ability === "ABILITY_MAGIC_GUARD") return undefined;
  return { hp: Math.max(1, Math.floor(b.stats.hp / 8)), liquidOoze: b.ability === "ABILITY_LIQUID_OOZE" };
}

/** HP a draining move gives back (Cmd_setdrainedhp: argument % of the HP dealt, else half; Big Root ×1.5).
 * Returns [min, max] healed, negative with Liquid Ooze, or null for other moves. */
function drainOf(move: string, r: DamageResult | null, attacker: Battler, defender: Battler): [number, number] | null {
  const m = moves[move];
  if (!r || !r.rolls.length || (m.effect !== "EFFECT_ABSORB" && m.effect !== "EFFECT_DREAM_EATER")) return null;
  const bigRoot = attacker.item && !attacker.embargo && items[attacker.item]?.holdEffect === "HOLD_EFFECT_BIG_ROOT";
  const heal = (dmg: number) => {
    const dealt = Math.min(dmg, defender.hp);
    const pct = typeof m.argument === "number" ? m.argument : 0;
    let h = Math.max(1, pct ? Math.floor((dealt * pct) / 100) : Math.floor(dealt / 2));
    if (bigRoot) h = Math.floor((h * 3) / 2);
    return Math.max(1, h);
  };
  const sign = defender.ability === "ABILITY_LIQUID_OOZE" ? -1 : 1;
  return [sign * heal(r.rolls[0]), sign * heal(r.rolls[r.rolls.length - 1])];
}

/** HP the attacker loses or gets back after a hit, apart from draining: a short label, [min, max] HP
 * (negative = lost) and a tooltip. Order as in Cmd_moveend: recoil (MOVEEND_RECOIL), then Life Orb or Shell Bell. */
interface SelfHp { label: string; hp: [number, number]; title: string }
function selfHpOf(move: string, r: DamageResult | null, attacker: Battler, defender: Battler, magicRoom: boolean): SelfHp[] {
  const m = moves[move];
  const out: SelfHp[] = [];
  const max = attacker.stats.hp;
  const abil = attacker.gastroAcid ? "ABILITY_NONE" : attacker.ability;
  // Mind Blown costs half the user's max HP whether it hits or not (manipulatedamage DMG_1_2_ATTACKER_HP, no Magic Guard check).
  if (m.effect === "EFFECT_MIND_BLOWN") {
    const h = Math.floor(max / 2);
    out.push({ label: "costs", hp: [-h, -h], title: `Costs ${h} of ${max} HP (half its max HP), even if it misses. Magic Guard doesn't stop it in Inclement` });
  }
  const dealt = !!r && r.rolls.length > 0 && r.effectiveness > 0 && !r.disguise;
  if (!dealt) return out;
  // HP the target actually loses: capped by its HP left, Sturdy / Focus Sash keep it at 1.
  const lost = (dmg: number) => {
    const cap = r!.hangsOn && defender.hp === defender.stats.hp ? defender.hp - 1 : defender.hp;
    return Math.max(0, Math.min(dmg, cap));
  };
  const lo = r!.rolls[0], hi = r!.rolls[r!.rolls.length - 1];
  // Recoil: a share of the HP dealt (gBattleScripting.savedDmg), at least 1. Rock Head stops it, except for Struggle
  // (1/4 of max HP). Magic Guard doesn't stop recoil in Inclement (BattleScript_MoveEffectRecoil has no check).
  const share = ({ EFFECT_RECOIL_25: 4, EFFECT_RECOIL_33: 3, EFFECT_RECOIL_33_STATUS: 3, EFFECT_RECOIL_50: 2 } as Record<string, number>)[m.effect];
  let recoil: [number, number] = [0, 0];
  if (m.effect === "EFFECT_RECOIL_HP_25") {
    const h = Math.max(1, Math.floor(max / 4));
    recoil = [h, h];
    out.push({ label: "recoil", hp: [-h, -h], title: `Recoil: ${h} of ${max} HP (a quarter of its max HP; Rock Head doesn't stop it)` });
  } else if (share && abil !== "ABILITY_ROCK_HEAD") {
    recoil = [Math.max(1, Math.floor(lost(lo) / share)), Math.max(1, Math.floor(lost(hi) / share))];
    out.push({ label: "recoil", hp: [-recoil[0], -recoil[1]],
      title: `Recoil: ${recoil[0]}–${recoil[1]} of ${max} HP (1/${share} of the HP it takes off, which is capped by the target's HP left).`
        + (abil === "ABILITY_MAGIC_GUARD" ? " Magic Guard doesn't stop recoil in Inclement" : " Rock Head would stop it") });
  }
  // Life Orb / Shell Bell (ITEMEFFECT_LIFEORB_SHELLBELL): not with Sheer Force on a move it boosts, nor without the item's effect.
  const hold = attacker.embargo || magicRoom || abil === "ABILITY_KLUTZ" ? "" : (attacker.item && items[attacker.item]?.holdEffect) || "";
  const sheerForce = abil === "ABILITY_SHEER_FORCE" && m.flags.includes("FLAG_SHEER_FORCE_BOOST");
  if (sheerForce || attacker.hp <= 0) return out;
  if (hold === "HOLD_EFFECT_LIFE_ORB" && abil !== "ABILITY_MAGIC_GUARD") {
    const h = Math.max(1, Math.floor(max / 10));
    out.push({ label: "Life Orb", hp: [-h, -h], title: `Life Orb: loses ${h} of ${max} HP (a tenth of its max HP) after hitting` });
  } else if (hold === "HOLD_EFFECT_SHELL_BELL") {
    // Inclement's Shell Bell heals a third of the HP the holder is missing (after recoil), not a share of the damage.
    // No heal at full HP or if the recoil made it faint.
    // A draining move heals first (during the move), so Shell Bell works on what's still missing after that.
    const drain = drainOf(move, r, attacker, defender) ?? [0, 0];
    const heal = (rec: number, dr: number) => {
      const hp = Math.min(max, attacker.hp + dr) - rec;
      if (hp <= 0 || hp >= max) return 0;
      return Math.max(1, Math.floor((max - hp) / 3));
    };
    const a = heal(recoil[0], drain[0]), b = heal(recoil[1], drain[1]);
    if (a || b) out.push({ label: "Shell Bell", hp: [Math.min(a, b), Math.max(a, b)],
      title: `Shell Bell: heals ${Math.min(a, b)}${a !== b ? `–${Math.max(a, b)}` : ""} of ${max} HP. In Inclement it heals a third of the HP it's missing${recoil[1] ? " (after recoil)" : drain[1] > 0 ? " (after the drain heals)" : ""}, not a share of the damage` });
  }
  return out;
}

// ---------- A side: two slots (B only in doubles) and its field conditions ----------

interface SideState {
  slots: [Setup, Setup];
  /** Slot shown and used in the calculations (0 = A, 1 = B). */
  sel: number;
  side: Side;
}

/** Set when the opponent came from a trainer: the AI needs the whole party. */
const SETTINGS_KEY = "inclement-calc.settings.";

interface EnemyTrainer {
  trainer: string;
  party: Setup[];
  /** Party index in each slot (-1 = not from this trainer's party). */
  active: [number, number];
  /** Party indexes marked as fainted: the AI won't switch to them. */
  fainted?: number[];
  /** Two-trainer battle (Edwardo + Flint): the partner sends out slot B; its Pokémon are party[split...]. */
  partner?: string;
  split?: number;
}

type Ctx = Partial<MoveContext>;
type Rooms = Pick<Field, "trickRoom" | "gravity" | "magicRoom" | "wonderRoom" | "inverse">;
/** Trainers fought as an inverse battle. In the source only Tate & Liza's first party is marked "Inverse Battle!"
 * (trainer_parties.h); the flag itself (FLAG_SYS_INVERSE_BATTLE) is set by map scripts, which we don't have. */
const INVERSE_TRAINERS = new Set(["TRAINER_TATE_AND_LIZA_1"]);
const ctxOf = (s: Setup): Ctx => ({ damageTaken: s.damageTaken || undefined, beatUpParty: s.party });

// ---------- App ----------

export default function App() {
  const [player, setPlayer] = useState<SideState>(() => ({
    slots: [
      defaultSetup("SPECIES_SWAMPERT", ["MOVE_EARTHQUAKE", "MOVE_SURF", "MOVE_ICE_BEAM"]),
      defaultSetup("SPECIES_GARDEVOIR", ["MOVE_PSYCHIC", "MOVE_MOONBLAST", "MOVE_THUNDERBOLT"]),
    ],
    sel: 0,
    side: {},
  }));
  const [enemy, setEnemy] = useState<SideState>(() => ({
    slots: [
      defaultSetup("SPECIES_METAGROSS", ["MOVE_METEOR_MASH", "MOVE_ZEN_HEADBUTT"]),
      defaultSetup("SPECIES_SALAMENCE", ["MOVE_DRAGON_CLAW", "MOVE_EARTHQUAKE"]),
    ],
    sel: 0,
    side: {},
  }));
  const [enemyTrainer, setEnemyTrainer] = useState<EnemyTrainer | null>(null);
  const [box, setBox] = useState<BoxEntry[]>(loadBox);
  const starter = useMemo(() => boxStarter(box), [box]);
  const aiDebug = useRef<unknown>(null);
  // Settings, remembered in this browser.
  const [difficulty, setDifficultyOnly] = useState(() => localStorage.getItem(SETTINGS_KEY + "difficulty") ?? "Hard");
  const [trainerEvs, setTrainerEvs] = useState(() => localStorage.getItem(SETTINGS_KEY + "trainerEvs") !== "off");
  useEffect(() => {
    localStorage.setItem(SETTINGS_KEY + "difficulty", difficulty);
    localStorage.setItem(SETTINGS_KEY + "trainerEvs", trainerEvs ? "on" : "off");
  }, [difficulty, trainerEvs]);
  /** Inclement gives trainer Pokémon their EVs on Hard and Challenge, not on Normal: a new difficulty sets the EV
   *  switch. The same difficulty again (every NuzDiary link or save import repeats it) keeps what you chose. */
  const evsFor = (d: string) => (d === difficulty ? trainerEvs : d !== "Normal");
  const setDifficulty = (d: string) => {
    setTrainerEvs(evsFor(d));
    setDifficultyOnly(d);
  };
  const [playerLevel, setPlayerLevel] = useState(15);
  useEffect(() => saveBox(box), [box]);
  // The level enemy trainers scale from: the highest level in your planning area, kept in step whenever the team changes
  // (it can still be typed in by hand).
  const teamTop = plannedOf(box).reduce((top, e) => Math.max(top, e.setup.level), 0);
  useEffect(() => { if (teamTop > 0) setPlayerLevel(teamTop); }, [teamTop]);
  const [trainerKey, setTrainerKey] = useState("TRAINER_ROXANNE_1");
  const boxRef = useRef(box);
  boxRef.current = box;
  // Opened from NuzDiary (#nuzdiary=...): the import prompt, when one is needed.
  const [handoff, setHandoff] = useState<DecodedHandoff | null>(null);
  const clearHash = () => history.replaceState(null, "", window.location.pathname + window.location.search);
  const closeHandoff = () => {
    setHandoff(null);
    clearHash();
  };

  /** Loads a trainer's team on the opponent side: its lead (and partner, in a double battle) on the field. */
  const openFight = (key: string, level: number, evsOn: boolean) => {
    const t = trainers[key];
    const party = t.party.map((m) => fromTrainerMon(m, level, evsOn, t.party));
    setTrainerKey(key);
    if (t.double && party.length >= 2) {
      setDoubles(true);
      setEnemy((st) => ({ ...st, slots: [party[0], party[1]], sel: 0 }));
      setEnemyTrainer({ trainer: key, party, active: [0, 1] });
    } else {
      setDoubles(false);
      setEnemy((st) => ({ ...st, slots: [party[0], st.slots[1]], sel: 0 }));
      setEnemyTrainer({ trainer: key, party, active: [0, -1] });
    }
  };

  const applyHandoff = (h: DecodedHandoff, replace: boolean) => {
    const next = replace ? [] : [...boxRef.current];
    const ids: string[] = [];
    // The planning area is yours: new Pokémon join it only if it's empty (then the save's party fills it).
    const fillPlan = plannedOf(next).length === 0;
    for (const d of h.mons) {
      const build = buildOf(fromImported(d.mon));
      const at = d.pid !== undefined ? next.findIndex((e) => e.pid === d.pid) : -1;
      if (at >= 0) {
        next[at] = { ...next[at], nickname: d.mon.nickname, state: d.state, setup: build,
          planned: d.state === "dead" ? false : fillPlan ? d.state === "party" : next[at].planned };
        ids.push(next[at].id);
      } else {
        const id = newId();
        next.push({ id, pid: d.pid, nickname: d.mon.nickname, state: d.state, setup: build, planned: fillPlan && d.state === "party" });
        ids.push(id);
      }
    }
    setBox(next);
    // The first living party members go on the field (slot A, and B in doubles); others already on the field
    // from the box get the new build, keeping their HP, status and boosts.
    const lead = h.mons.map((d, i) => (d.state === "party" ? next.find((e) => e.id === ids[i]) : undefined)).filter((e): e is BoxEntry => !!e);
    setPlayer((st) => {
      const slots = st.slots.map((s) => {
        const e = s.boxId ? next.find((x) => x.id === s.boxId) : undefined;
        return e && e.setup.species === s.species
          ? { ...e.setup, hpPercent: s.hpPercent, status: s.status, stages: s.stages, boxId: e.id }
          : s;
      }) as [Setup, Setup];
      if (lead[0]) slots[0] = { ...lead[0].setup, boxId: lead[0].id };
      if (lead[1]) slots[1] = { ...lead[1].setup, boxId: lead[1].id };
      return { ...st, slots, sel: lead.length ? 0 : st.sel };
    });
    closeHandoff();
  };

  /** A hand-off arrived: open the fight, then update silently, or ask when there are new Pokémon. */
  const receiveHandoff = (h: DecodedHandoff) => {
    const evsOn = h.difficulty ? evsFor(h.difficulty) : trainerEvs;
    const level = h.playerLevel ?? playerLevel;
    if (h.difficulty) setDifficulty(h.difficulty);
    if (h.playerLevel) setPlayerLevel(h.playerLevel);
    if (h.trainer) { rememberRival(h.trainer); openFight(h.trainer, level, evsOn); }
    if (h.trainerMissing) h.errors.unshift(`Couldn't find the trainer "${h.trainerMissing}" in Inclement's data: pick it in the opponent's panel.`);
    const saved = boxRef.current;
    const allKnown = h.mons.length > 0 && h.mons.every((m) => m.pid !== undefined && saved.some((e) => e.pid === m.pid));
    if (allKnown) applyHandoff(h, false); // clicked often from NuzDiary: no prompt for Pokémon already saved
    if (!allKnown && h.mons.length) setHandoff(h); // new Pokémon: ask
    else if (h.errors.length) setHandoff({ ...h, mons: [] }); // just the notes
    else clearHash();
  };
  const readHash = () => {
    try {
      const h = handoffFromHash(window.location.hash);
      if (h) receiveHandoff(decodeHandoff(h));
    } catch {
      setHandoff({ mons: [], errors: ["The NuzDiary link couldn't be read (it may have been cut short)."] });
    }
  };
  // On load, and when a calc tab that's already open gets a new link (only the fragment changes).
  const readHashRef = useRef(readHash);
  readHashRef.current = readHash;
  useEffect(() => {
    readHashRef.current();
    const onHash = () => readHashRef.current();
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  const [weather, setWeather] = useState<WeatherKind>("none");
  const [weatherSource, setWeatherSource] = useState<WeatherSource>("move");
  const [terrain, setTerrain] = useState<Terrain>("none");
  const [doubles, setDoubles] = useState(false);
  const [rooms, setRooms] = useState<Rooms>({});
  const [selected, setSelected] = useState<{ side: "player" | "enemy"; index: number }>({ side: "player", index: 0 });

  const field: Field = { weather, weatherSource, terrain, doubles, ...rooms };
  const pSel = doubles ? player.sel : 0;
  const eSel = doubles ? enemy.sel : 0;
  const pMon = player.slots[pSel];
  const eMon = enemy.slots[eSel];
  // Leech Seed: the seeded Pokémon feeds the one facing it (in doubles we assume the selected one seeded it).
  // "Trainer EVs off" (Normal difficulty) leaves EVs out on both sides: your Pokémon are calculated without theirs too.
  const mine = (x: Setup): Setup => (trainerEvs ? x : { ...x, evs: EV0 });
  const pBattler = useMemo(() => ({ ...toBattler(mine(pMon)), leechFrom: seedFrom(eMon) }), [pMon, eMon, trainerEvs]); // eslint-disable-line react-hooks/exhaustive-deps
  const eBattler = useMemo(() => ({ ...toBattler(eMon), leechFrom: seedFrom(mine(pMon)) }), [pMon, eMon, trainerEvs]); // eslint-disable-line react-hooks/exhaustive-deps
  // In doubles the other slot of each side is the partner (Friend Guard, Battery, Helping Hand-style boosts...).
  const pAlly = useMemo(() => (doubles ? toBattler(mine(player.slots[1 - pSel])) : undefined), [doubles, player.slots, pSel, trainerEvs]); // eslint-disable-line react-hooks/exhaustive-deps
  const eAlly = useMemo(() => (doubles ? toBattler(enemy.slots[1 - eSel]) : undefined), [doubles, enemy.slots, eSel]);

  const playerBattle: Battle = { field, attacker: pBattler, defender: eBattler, attackerSide: player.side, defenderSide: enemy.side, attackerAlly: pAlly, defenderAlly: eAlly };
  const enemyBattle: Battle = { field, attacker: eBattler, defender: pBattler, attackerSide: enemy.side, defenderSide: player.side, attackerAlly: eAlly, defenderAlly: pAlly };
  // Best defenders against the enemy on display: each saved Pokémon at the level cap (evolved as it would be by
  // then), full HP, no boosts; the most any of the enemy's moves would do to it (highest roll), as % of its HP.
  const defense = useMemo(() => {
    const byId: Record<string, DefenseScore> = {};
    for (const e of box) {
      if (e.state === "dead") continue;
      const s = atCap(e.setup, playerLevel);
      const b = toBattler(mine({ ...s, hpPercent: 100, status: "none", stages: { atk: 0, def: 0, spa: 0, spd: 0, spe: 0 } }));
      let worst = { pct: 0, move: "" };
      for (const m of eMon.moves) {
        if (!m || !moves[m]?.power) continue;
        const r = calculateDamage({ field, attacker: eBattler, defender: b, attackerSide: enemy.side, defenderSide: player.side }, m, ctxOf(eMon));
        const hi = r.rolls.length ? r.rolls[r.rolls.length - 1] : 0;
        const pct = (100 * hi) / b.stats.hp;
        if (pct > worst.pct || !worst.move) worst = { pct, move: m };
      }
      byId[e.id] = { pct: worst.pct, move: worst.move, species: s.species, level: s.level };
    }
    return { against: eMon.species, byId };
  }, [box, eMon, eBattler, field, enemy.side, player.side, playerLevel, trainerEvs]); // eslint-disable-line react-hooks/exhaustive-deps
  const resultsOf = (battle: Battle, s: Setup) =>
    s.moves.map((m, i) => (m ? calculateDamage(battle, m, { ...ctxOf(s), isCrit: !!s.crits?.[i], hitCount: s.hitCounts?.[i] ?? undefined }) : null));
  // The other damage for situational moves; `likely` when the turn order shown makes it happen (same priority).
  const altsOf = (battle: Battle, s: Setup, firstNow: boolean | null): (AltResult | null)[] =>
    s.moves.map((m, i) => {
      const sit = m ? situationalFor(m, s.abilityOff ? "" : s.ability) : null;
      if (!m || !sit) return null;
      const result = calculateDamage(battle, m, { ...ctxOf(s), isCrit: !!s.crits?.[i], hitCount: s.hitCounts?.[i] ?? undefined, ...sit.ctx });
      if (!result.rolls.length) return null;
      const likely = firstNow !== null && moves[m].priority === 0 && (sit.order === "first" ? firstNow : sit.order === "last" ? !firstNow : false);
      return { tell: sit.tell, result, likely };
    });
  const toggleDisabled = (which: "player" | "enemy", s: Setup, i: number) => {
    const m = s.moves[i];
    updateSlot(which, which === "player" ? pSel : eSel, { ...s, disabled: s.disabled === m ? undefined : m });
  };
  const setHits = (which: "player" | "enemy", s: Setup, i: number, n: number | null) => {
    const hitCounts = [0, 1, 2, 3].map((j) => (j === i ? n : s.hitCounts?.[j] ?? null));
    updateSlot(which, which === "player" ? pSel : eSel, { ...s, hitCounts });
  };
  const toggleCrit = (which: "player" | "enemy", s: Setup, i: number) => {
    const crits = [0, 1, 2, 3].map((j) => (j === i ? !s.crits?.[j] : !!s.crits?.[j]));
    updateSlot(which, which === "player" ? pSel : eSel, { ...s, crits });
  };
  // Who moves first (same priority): the faster one, or the slower one under Trick Room; a tie is a coin flip.
  const pSpeed = battleSpeed(pBattler, player.side, field, [pAlly, eBattler, eAlly]);
  const eSpeed = battleSpeed(eBattler, enemy.side, field, [eAlly, pBattler, pAlly]);
  const order: "player" | "enemy" | "tie" = pSpeed === eSpeed ? "tie" : (pSpeed > eSpeed) !== !!rooms.trickRoom ? "player" : "enemy";
  // Doubles: all four ranked (same priority). Rank = 1 + how many are faster; equal Speeds share a rank (coin flip).
  const fieldMons = doubles
    ? ([["player", 0], ["player", 1], ["enemy", 0], ["enemy", 1]] as const).map(([side, slot]) => {
        const st = side === "player" ? player : enemy;
        const b = toBattler(side === "player" ? mine(st.slots[slot]) : st.slots[slot]);
        return { side, slot, species: st.slots[slot].species, b, sideState: st.side };
      })
    : [];
  const ranked = fieldMons.map((m) => ({
    ...m,
    speed: battleSpeed(m.b, m.sideState, field, fieldMons.filter((x) => x !== m).map((x) => x.b)),
  }));
  const faster = (a: number, b: number) => (rooms.trickRoom ? a < b : a > b);
  const withRank = ranked
    .map((m) => ({ ...m, rank: 1 + ranked.filter((x) => faster(x.speed, m.speed)).length, tie: ranked.some((x) => x !== m && x.speed === m.speed) }))
    .sort((x, y) => x.rank - y.rank);
  // The turn-order strip under the moves: all four in doubles, the two in singles.
  const turnChips = doubles ? withRank : (() => {
    const two = [
      { side: "player" as const, slot: 0, species: pMon.species, speed: pSpeed },
      { side: "enemy" as const, slot: 0, species: eMon.species, speed: eSpeed },
    ];
    return two.map((m) => ({ ...m, rank: 1 + two.filter((x) => faster(x.speed, m.speed)).length, tie: pSpeed === eSpeed }))
      .sort((x, y) => x.rank - y.rank);
  })();
  const ORD = ["1st", "2nd", "3rd", "4th"];
  const firstBadge = (side: "player" | "enemy") => {
    if (doubles) {
      const me = withRank.find((m) => m.side === side && m.slot === (side === "player" ? pSel : eSel))!;
      return { cls: me.tie ? "tie" : me.rank === 1 ? "first" : "second", text: `${ORD[me.rank - 1]} of 4${me.tie ? " (tie)" : ""} · ${me.speed}` };
    }
    return order === "tie" ? { cls: "tie", text: `Speed tie (${pSpeed}): 50/50` }
      : order === side ? { cls: "first", text: `Moves first · ${side === "player" ? pSpeed : eSpeed} vs ${side === "player" ? eSpeed : pSpeed}${rooms.trickRoom ? " (Trick Room)" : ""}` }
      : { cls: "second", text: `Moves second · ${side === "player" ? pSpeed : eSpeed}` };
  };
  const pResults = resultsOf(playerBattle, pMon);
  const eResults = resultsOf(enemyBattle, eMon);
  // Singles: turn order is known (null on a tie or in doubles, where it's shown per Pokémon anyway).
  const pFirst = doubles || order === "tie" ? null : order === "player";
  const pAlts = altsOf(playerBattle, pMon, pFirst);
  const eAlts = altsOf(enemyBattle, eMon, pFirst === null ? null : !pFirst);

  /** Doubles: drag one field Pokémon onto the other to swap their slots (A <-> B). The one being edited stays selected. */
  const swapSlots = (which: "player" | "enemy") => {
    const swap = (st: SideState): SideState => ({ ...st, slots: [st.slots[1], st.slots[0]], sel: st.sel ? 0 : 1 });
    if (which === "player") setPlayer(swap);
    else {
      setEnemy(swap);
      setEnemyTrainer((et) => (et ? { ...et, active: [et.active[1], et.active[0]] } : et));
    }
  };
  const updateSlot = (which: "player" | "enemy", slot: number, s: Setup) => {
    const set = which === "player" ? setPlayer : setEnemy;
    if (which === "player" && s.boxId) {
      const entry = box.find((e) => e.id === s.boxId);
      // A different species is a different Pokémon: stop saving into the old entry. Its Mega form is the same
      // Pokémon: edits still save, but the entry keeps its base form and ability.
      const baseOf = (k: string) => species[k]?.baseSpecies ?? k;
      if (!entry || baseOf(entry.setup.species) !== baseOf(s.species)) s = { ...s, boxId: undefined };
      else if (entry.setup.species === s.species) setBox((b) => b.map((e) => (e.id === s.boxId ? { ...e, setup: buildOf(s) } : e)));
      else {
        const keep = { species: entry.setup.species, ability: entry.setup.ability };
        setBox((b) => b.map((e) => (e.id === s.boxId ? { ...e, setup: { ...buildOf(s), ...keep } } : e)));
      }
    }
    set((st) => ({ ...st, slots: (slot === 0 ? [s, st.slots[1]] : [st.slots[0], s]) as [Setup, Setup] }));
  };

  // Difficulty (EVs) and your level (trainer levels follow it) change the loaded trainer's Pokémon: rebuild them,
  // keeping the HP, status and boosts of those on the field.
  const trainerKeyRef = useRef(enemyTrainer?.trainer);
  trainerKeyRef.current = enemyTrainer?.trainer;
  useEffect(() => {
    const key = trainerKeyRef.current;
    if (!key) return;
    const { party } = buildEnemyParty(key, enemyTrainer?.partner, playerLevel, trainerEvs);
    setEnemyTrainer((et) => (et && et.trainer === key ? { ...et, party } : et));
    setEnemy((st) => {
      const et = enemyTrainer;
      if (!et || et.trainer !== key) return st;
      const slots = st.slots.map((s, i) => {
        const fresh = party[et.active[i]];
        return fresh && fresh.species === s.species ? { ...fresh, hpPercent: s.hpPercent, status: s.status, stages: s.stages } : s;
      }) as [Setup, Setup];
      return { ...st, slots };
    });
  }, [trainerEvs, playerLevel]); // eslint-disable-line react-hooks/exhaustive-deps

  const loadFromBox = (e: BoxEntry) => updateSlot("player", pSel, { ...e.setup, boxId: e.id });
  const saveCurrent = () => {
    const id = newId();
    setBox((b) => [...b, { id, state: "box", planned: true, setup: buildOf(pMon) }]);
    setPlayer((st) => {
      const slots = [...st.slots] as [Setup, Setup];
      slots[pSel] = { ...slots[pSel], boxId: id };
      return { ...st, slots };
    });
  };
  // Party members not on the field: the AI's view of your team (dead ones are gone).
  const activeIds = new Set(player.slots.slice(0, doubles ? 2 : 1).map((s) => s.boxId).filter(Boolean));
  // Your party for the AI: the planning area (first 6), minus those already on the field.
  const bench = plannedOf(box).slice(0, PARTY_SIZE).filter((e) => !activeIds.has(e.id)).map((e) => e.setup);

  const loadTrainerMon = (trainer: string, party: Setup[], index: number, isDouble: boolean) => {
    // A new opponent: inverse on for the trainers known to fight that way, off otherwise (you can still flip it).
    if (enemyTrainer?.trainer !== trainer) setRooms((r) => ({ ...r, inverse: INVERSE_TRAINERS.has(trainer) }));
    if (isDouble && party.length >= 2 && !(enemyTrainer?.trainer === trainer && doubles)) {
      // First load from a double-battle trainer: send out the clicked Pokémon with a partner.
      const second = index === 0 ? 1 : 0;
      setDoubles(true);
      setEnemy((st) => ({ ...st, slots: [party[index], party[second]], sel: 0 }));
      setEnemyTrainer({ trainer, party, active: [index, second] });
      return;
    }
    const same = enemyTrainer?.trainer === trainer ? enemyTrainer : null;
    // With a partner each trainer has its own slot: A for the first trainer's Pokémon, B for the partner's.
    const slot = same?.partner && same.split !== undefined ? (index >= same.split ? 1 : 0) : doubles ? enemy.sel : 0;
    // Same trainer: keep the party as edited, and store the outgoing Pokémon's HP, status etc. for when it returns.
    const kept = same ? [...same.party] : party;
    if (same && same.active[slot] >= 0) kept[same.active[slot]] = enemy.slots[slot];
    updateSlot("enemy", slot, kept[index]);
    const active: [number, number] = same ? [same.active[0], same.active[1]] : [-1, -1];
    active[slot] = index;
    if (active[1 - slot] === index) active[1 - slot] = -1;
    setEnemyTrainer(same ? { ...same, party: kept, active } : { trainer, party: kept, active, fainted: [] });
  };
  /** Two-trainer battle: add (or remove, with null) the partner who sends out slot B. */
  const setPartner = (partner: string | null) => {
    const et = enemyTrainer;
    if (!et) return;
    const { party, split } = buildEnemyParty(et.trainer, partner ?? undefined, playerLevel, trainerEvs);
    const limit = split ?? party.length;
    const a = et.active[0] >= 0 && et.active[0] < Math.min(limit, et.split ?? Infinity) ? et.active[0] : 0;
    const fainted = (et.fainted ?? []).filter((i) => i < Math.min(limit, et.split ?? Infinity));
    if (!partner || split === undefined) {
      setEnemyTrainer({ trainer: et.trainer, party, active: [a, -1], fainted });
      return;
    }
    setDoubles(true);
    setEnemy((st) => ({ ...st, slots: [et.active[0] === a ? st.slots[0] : party[a], party[split]], sel: 0 }));
    setEnemyTrainer({ trainer: et.trainer, partner, split, party, active: [a, split], fainted });
  };
  /** The loaded trainer sends in party[index] in the selected slot; with outFainted the one leaving is marked fainted. */
  const sendIn = (index: number, outFainted: boolean) => {
    if (!enemyTrainer) return;
    const slot = doubles ? enemy.sel : 0;
    const out = enemyTrainer.active[slot];
    loadTrainerMon(enemyTrainer.trainer, enemyTrainer.party, index, false);
    if (outFainted && out >= 0)
      setEnemyTrainer((et) => et && { ...et, fainted: [...new Set([...(et.fainted ?? []), out])].filter((i) => i !== index) });
  };
  const toggleFainted = (i: number) =>
    setEnemyTrainer((et) => et && { ...et, fainted: et.fainted?.includes(i) ? et.fainted.filter((x) => x !== i) : [...(et.fainted ?? []), i] });

  const isPlayer = selected.side === "player";
  const selSetup = isPlayer ? pMon : eMon;
  const selIndex = selSetup.moves[selected.index] ? selected.index : selSetup.moves.findIndex(Boolean);

  return (
    <main>
      <header className="topbar">
        <h1>Inclement Emerald Calc</h1>
        <span className="muted">Damage and AI from Inclement Emerald's own source (v1.13)</span>
        <InfoButton />
        <DebugButton getState={() => ({
          app: "inclement-calc", at: new Date().toISOString(),
          doubles, weather, weatherSource, terrain, rooms, playerLevel, difficulty, trainerEvs, trainerKey,
          player, enemy, enemyTrainer, planned: plannedOf(box).map((e) => ({ id: e.id, setup: e.setup })),
          ai: aiDebug.current,
        })} />
      </header>

      <section className="movebar">
        <MoveButtons doubles={doubles} magicRoom={!!rooms.magicRoom} terrain={terrain} setup={pMon} results={pResults} alts={pAlts} attacker={pBattler} defender={eBattler} align="left" order={firstBadge("player")} onCrit={(i) => toggleCrit("player", pMon, i)} onDisable={(i) => toggleDisabled("player", pMon, i)} onHits={(i, n) => setHits("player", pMon, i, n)}
          selected={isPlayer ? selIndex : -1} onPick={(i) => setSelected({ side: "player", index: i })} />
        <MoveButtons doubles={doubles} magicRoom={!!rooms.magicRoom} terrain={terrain} setup={eMon} results={eResults} alts={eAlts} attacker={eBattler} defender={pBattler} align="right" order={firstBadge("enemy")} onCrit={(i) => toggleCrit("enemy", eMon, i)} onDisable={(i) => toggleDisabled("enemy", eMon, i)} onHits={(i, n) => setHits("enemy", eMon, i, n)}
          selected={!isPlayer ? selIndex : -1} onPick={(i) => setSelected({ side: "enemy", index: i })} />
      </section>
      <div className="turn-order" title={`Turn order for moves of the same priority${turnChips.some((m) => m.tie) ? ". Equal Speeds: a coin flip each turn" : ""}`}>
        <span className="muted small">Turn order{rooms.trickRoom ? " (Trick Room)" : ""}:</span>
        {turnChips.map((m) => (
          <span key={`${m.side}${m.slot}`} className={`turn-chip ${m.side === "player" ? "mine" : "foe"}${m.tie ? " tie" : ""}`}>
            <b>{m.rank}</b> {speciesLabel(m.species)} <span className="muted">{m.speed}</span>
          </span>
        ))}
      </div>

      <MainResult attacker={selSetup} defenderSetup={isPlayer ? eMon : pMon} index={selIndex}
        result={selIndex >= 0 ? (isPlayer ? pResults : eResults)[selIndex] : null}
        defender={isPlayer ? eBattler : pBattler} battle={isPlayer ? playerBattle : enemyBattle}
        ctx={{ ...ctxOf(selSetup), isCrit: !!selSetup.crits?.[selIndex], hitCount: selSetup.hitCounts?.[selIndex] ?? undefined }}
        others={isPlayer ? [eAlly, pBattler, pAlly] : [pAlly, eBattler, eAlly]} />

      <div className="grid">
        <MonPanel title="Your Pokémon" state={player} doubles={doubles} battler={pBattler} levelCap={playerLevel} evsOff={!trainerEvs}
          onSel={(i) => setPlayer((st) => ({ ...st, sel: i }))} onSwap={() => swapSlots("player")}
          onChange={(s) => updateSlot("player", pSel, s)}
          onSide={(side) => setPlayer((st) => ({ ...st, side }))} field={field} others={[pAlly, eBattler, eAlly]}
          footer={<>
            <BoxPanel entries={box} onEntries={setBox} activeId={pMon.boxId} onLoad={loadFromBox} defense={defense}
              onSaveCurrent={saveCurrent} makeSetup={fromImported}
              onSaveFile={(h, d, top) => { setHandoff(h); setDifficulty(d); if (top) setPlayerLevel(top); }} />
            {/* Import confirmations (save file, NuzDiary link) appear here, next to the saved Pokémon they change. */}
            {handoff && <HandoffBanner h={handoff} box={box} onImport={(replace) => applyHandoff(handoff, replace)} onClose={closeHandoff} />}
          </>} />

        <div className="center">
          <FieldPanel doubles={doubles} setDoubles={setDoubles} weather={weather} setWeather={setWeather}
            weatherSource={weatherSource} setWeatherSource={setWeatherSource} terrain={terrain} setTerrain={setTerrain}
            rooms={rooms} setRooms={setRooms}
            playerSide={player.side} enemySide={enemy.side}
            onPlayerSide={(side) => setPlayer((st) => ({ ...st, side }))} onEnemySide={(side) => setEnemy((st) => ({ ...st, side }))} />
          {enemyTrainer ? (
            <AiPanel trainer={enemyTrainer.trainer} doubles={doubles} onSendIn={sendIn} debugRef={aiDebug}
              trainerB={doubles ? enemyTrainer.partner : undefined} partnerStart={enemyTrainer.split}
              enemyParty={enemyTrainer.party} enemyActive={enemyTrainer.active} enemyFainted={enemyTrainer.fainted ?? []}
              enemyOnField={enemy.slots} aiSlot={eSel} onAiSlot={(i) => setEnemy((st) => ({ ...st, sel: i }))}
              players={[mine(player.slots[0]), mine(player.slots[1])]} bench={bench.map(mine)} weather={weather} weatherSource={weatherSource} terrain={terrain}
              trickRoom={rooms.trickRoom} gravity={rooms.gravity} inverse={rooms.inverse}
              playerSide={player.side} enemySide={enemy.side} />
          ) : (
            <section className="panel">
              <h2>AI</h2>
              <p className="muted">Load a trainer's Pokémon in the opponent's panel to see what the AI will do.</p>
            </section>
          )}
          <FightNotes trainer={enemyTrainer?.partner ? `${enemyTrainer.trainer}+${enemyTrainer.partner}` : enemyTrainer?.trainer ?? trainerKey} />
        </div>

        <MonPanel title="Opponent" state={enemy} doubles={doubles} battler={eBattler}
          onSel={(i) => setEnemy((st) => ({ ...st, sel: i }))}
          // Two trainers: each slot belongs to its own trainer, so no swapping.
          onSwap={enemyTrainer?.partner ? undefined : () => swapSlots("enemy")}
          onChange={(s) => updateSlot("enemy", eSel, s)}
          onSide={(side) => setEnemy((st) => ({ ...st, side }))} field={field} others={[eAlly, pBattler, pAlly]}
          spriteMenu={enemyTrainer ? (slot, close) => enemyTrainer.active[slot] >= 0 && !(enemyTrainer.fainted ?? []).includes(enemyTrainer.active[slot]) && (
            <FaintMenu species={enemy.slots[slot].species} party={enemyTrainer.party}
              active={enemyTrainer.active.slice(0, doubles ? 2 : 1)} fainted={enemyTrainer.fainted ?? []}
              range={enemyTrainer.partner && enemyTrainer.split !== undefined ? (slot === 0 ? [0, enemyTrainer.split] : [enemyTrainer.split, enemyTrainer.party.length]) : undefined}
              onReplace={(j) => { sendIn(j, true); close(); }} onFaint={() => { toggleFainted(enemyTrainer.active[slot]); close(); }} onClose={close} />
          ) : undefined}
          footer={<TrainerLoader onLoad={loadTrainerMon} doubles={doubles}
            partner={enemyTrainer?.trainer === trainerKey ? enemyTrainer.partner : undefined}
            split={enemyTrainer?.trainer === trainerKey ? enemyTrainer.split : undefined} setPartner={setPartner}
            active={enemyTrainer?.trainer === trainerKey ? enemyTrainer.active.slice(0, doubles ? 2 : 1) : []}
            canFaint={enemyTrainer?.trainer === trainerKey} fainted={enemyTrainer?.trainer === trainerKey ? enemyTrainer.fainted ?? [] : []}
            onToggleFainted={toggleFainted} difficulty={difficulty} setDifficulty={setDifficulty}
            trainerEvs={trainerEvs} setTrainerEvs={setTrainerEvs}
            playerLevel={playerLevel} setPlayerLevel={setPlayerLevel} trainer={trainerKey} setTrainer={setTrainerKey}
            starter={starter} />} />
      </div>
      <Footer />
    </main>
  );
}

// ---------- Move buttons (top bar) ----------

const pctOf = (n: number, max: number) => ((100 * n) / max).toFixed(1);

// Moves whose damage depends on what happens this turn: the situation, as a MoveContext change and a short tell.
// `order` marks the ones decided by turn order, so the tell can say when the current order makes it happen.
type Situational = { tell: string; ctx: Ctx; order?: "first" | "last" };
const SITUATIONAL: Record<string, Situational> = {
  EFFECT_PAYBACK: { tell: "if it moves last", ctx: { movesLast: true }, order: "last" },
  EFFECT_BOLT_BEAK: { tell: "if it moves first", ctx: { movesFirst: true }, order: "first" },
  EFFECT_REVENGE: { tell: "if hit first this turn", ctx: { hitByTargetThisTurn: true } },
  EFFECT_PURSUIT: { tell: "if the target switches", ctx: { targetSwitchingOut: true } },
  EFFECT_ASSURANCE: { tell: "if the target was hurt this turn", ctx: { targetHurtThisTurn: true } },
  EFFECT_RETALIATE: { tell: "after an ally fainted", ctx: { allyFaintedLastTurn: true } },
  EFFECT_STOMPING_TANTRUM: { tell: "after its last move failed", ctx: { lastMoveFailed: true } },
  EFFECT_LASH_OUT: { tell: "after a stat drop this turn", ctx: { statFellThisTurn: true } },
  EFFECT_ECHOED_VOICE: { tell: "at full power (5th use in a row)", ctx: { sameMoveTurns: 4 } },
  EFFECT_FURY_CUTTER: { tell: "at full power (4th hit in a row)", ctx: { furyCutterCount: 4 } },
  EFFECT_ROLLOUT: { tell: "on the 5th hit", ctx: { rolloutHit: 5 } },
};
function situationalFor(move: string, ability: string): Situational | null {
  const m = moves[move];
  if (!m || m.power === 0) return null;
  if (SITUATIONAL[m.effect]) return SITUATIONAL[m.effect];
  if (ability === "ABILITY_ANALYTIC" && move !== "MOVE_FUTURE_SIGHT" && move !== "MOVE_DOOM_DESIRE")
    return { tell: "with Analytic, if it moves last", ctx: { movesLast: true }, order: "last" };
  return null;
}
export type AltResult = { tell: string; result: DamageResult; likely: boolean };

function rangeText(r: DamageResult | null, defender: Battler): string {
  if (!r) return "";
  if (!r.rolls.length) return r.note?.startsWith("Status move") ? "status" : r.note ?? "—";
  const max = defender.stats.hp;
  // Multi-hit moves: the total for the fewest hits' low roll to the most hits' high roll.
  const counts = r.hits?.map((h) => h.count) ?? [1];
  const lo = r.rolls[0] * Math.min(...counts);
  const hi = r.rolls[r.rolls.length - 1] * Math.max(...counts);
  return lo === hi ? `${pctOf(lo, max)}%` : `${pctOf(lo, max)} – ${pctOf(hi, max)}%`;
}

const critPct = (c: number) => (c >= 1 ? "100%" : c >= 0.1 ? `${Math.round(c * 100)}%` : `${(c * 100).toFixed(1)}%`);

/** Mega Evolve (or revert) in place: same build, HP, status and boosts; the Mega takes its own ability and the stone. */
function MegaButtons({ s, onChange }: { s: Setup; onChange: (s: Setup) => void }) {
  const base = species[s.species]?.baseSpecies ?? s.species;
  const megas = Object.entries(species[base]?.megas ?? {});
  if (!megas.length) return null;
  const isMega = s.species !== base;
  return (
    <div className="toggles mega-row">
      {megas.map(([stone, mega]) => (
        <button key={mega} className={`seg mega ${s.species === mega ? "on" : ""}`}
          title={s.species === mega ? "Revert to the base form" : `Mega Evolve (holds ${items[stone]?.name ?? stone})`}
          onClick={() => s.species === mega
            ? onChange({ ...s, species: base, ability: s.baseAbility ?? species[base].abilities[0] ?? s.ability, baseAbility: undefined })
            : onChange({ ...s, species: mega, ability: species[mega].abilities[0] ?? s.ability, item: stone, itemOff: false,
              baseAbility: isMega ? s.baseAbility : s.ability })}>
          {s.species === mega ? `✦ ${species[mega].form ?? "Mega"} · Revert` : `Mega Evolve${megas.length > 1 ? ` ${(species[mega].form ?? "").replace(/^Mega ?/, "")}` : ""}`}
        </button>
      ))}
    </div>
  );
}

/** A type name in its colour. */
function TypeTag({ type }: { type: string }) {
  return <span className={`type t-${type.toLowerCase()}`}>{type}</span>;
}

/** The HP percent that gives exactly this HP (HP is floor(max × percent / 100)). */
const hpToPercent = (hp: number, max: number) => (hp >= max ? 100 : ((hp + 0.5) * 100) / max);

const TRIAGE_EFFECTS = new Set(["EFFECT_RESTORE_HP", "EFFECT_REST", "EFFECT_MORNING_SUN", "EFFECT_MOONLIGHT", "EFFECT_SYNTHESIS",
  "EFFECT_HEAL_PULSE", "EFFECT_HEALING_WISH", "EFFECT_SWALLOW", "EFFECT_WISH", "EFFECT_SOFTBOILED", "EFFECT_ABSORB", "EFFECT_ROOST"]);

/** The move's priority for this Pokémon, and what raised it (GetMovePriority: only the first rule that applies counts). */
function movePriority(b: Battler, move: string, terrain: Terrain): { priority: number; why?: string } {
  const mv = moves[move];
  const base = mv.priority;
  const types = b.types ?? species[b.species]?.types ?? [];
  // Gale Wings has no full-HP condition in Inclement (B_GALE_WINGS is GEN_6).
  if (b.ability === "ABILITY_GALE_WINGS" && mv.type === "Flying") return { priority: base + 1, why: "Gale Wings" };
  if (b.ability === "ABILITY_PRANKSTER" && mv.category === "Status") return { priority: base + 1, why: "Prankster" };
  if (mv.effect === "EFFECT_GRASSY_GLIDE" && terrain === "grassy" && !types.includes("Flying")
    && b.ability !== "ABILITY_LEVITATE" && b.item !== "ITEM_AIR_BALLOON") return { priority: base + 1, why: "Grassy Terrain" };
  if (b.ability === "ABILITY_TRIAGE") return TRIAGE_EFFECTS.has(mv.effect) ? { priority: base + 3, why: "Triage" } : { priority: base };
  if (b.ability === "ABILITY_BLITZ_BOXER" && mv.flags.includes("FLAG_IRON_FIST_BOOST")) return { priority: base + 1, why: "Blitz Boxer" };
  return { priority: base };
}

/** Why this move can't be picked right now ("" if it can): Disabled, or Encored into another move. */
function lockReason(s: Setup, m: string): string {
  if (!m) return "";
  if (s.disabled === m) return "Disabled";
  if (s.encore && s.moves.includes(s.encore) && m !== s.encore) return "Encored";
  return "";
}

/** Doubles: a move that hits more than one Pokémon, or picks its target at random. */
function moveReach(m: string): { label: string; cls: string; title: string } | null {
  const mv = moves[m];
  const dmg = mv.category !== "Status";
  switch (mv.target) {
    case "MOVE_TARGET_BOTH":
      return { label: "2 foes", cls: "both", title: `Hits both foes${dmg ? ". The damage shown has the ×0.75 for hitting more than one" : ""}` };
    case "MOVE_TARGET_FOES_AND_ALLY":
      return { label: "all 3", cls: "all", title: `Hits both foes and your partner too${dmg ? ". The damage shown has the ×0.75 for hitting more than one" : ""}` };
    case "MOVE_TARGET_RANDOM":
      return { label: "random", cls: "random", title: m === "MOVE_UPROAR"
        ? "Picks a random foe each turn, for 3 turns"
        : "Picks a random foe each turn while you're locked into it (2–3 turns), then confuses you" };
    default:
      return null;
  }
}

function MoveButtons(props: {
  doubles: boolean;
  magicRoom: boolean;
  terrain: Terrain;
  setup: Setup;
  results: (DamageResult | null)[];
  alts: (AltResult | null)[];
  attacker: Battler;
  defender: Battler;
  align: "left" | "right";
  selected: number;
  onPick: (i: number) => void;
  onCrit: (i: number) => void;
  onDisable: (i: number) => void;
  onHits: (i: number, n: number | null) => void;
  order: { cls: string; text: string };
}) {
  return (
    <div className={`moves ${props.align}`}>
      <div className={`moves-title order-${props.order.cls}`}>
        {speciesLabel(props.setup.species)} <span className="order-badge" title="For moves of the same priority">{props.order.text}</span>
      </div>
      {props.setup.moves.map((m, i) => (
        <div key={i} className={`move-row${lockReason(props.setup, m) ? " locked" : ""}`}
          title={lockReason(props.setup, m) ? `Can't be used: ${lockReason(props.setup, m)}` : undefined}>
          <button className={`seg move-btn ${props.selected === i ? "on" : ""}`} disabled={!m} onClick={() => props.onPick(i)}
            style={m ? ({ "--type": `var(--t-${moves[m].type.toLowerCase()})` } as CSSProperties) : undefined}>
            <span className="move-name">{m ? moves[m].name : "(No Move)"}</span>
            {m && (() => {
              const { priority, why } = movePriority(props.attacker, m, props.terrain);
              return priority !== 0 && (
                <span className={`move-prio${priority > 0 ? "" : " neg"}`}
                  title={`Priority ${priority > 0 ? "+" : ""}${priority}${why ? ` (${moves[m].priority > 0 ? "+" : ""}${moves[m].priority} raised by ${why})` : ""}: ${priority > 0 ? "goes before moves of lower priority" : "goes after moves of higher priority"}, whatever the Speed`}>
                  {priority > 0 ? "+" : ""}{priority}
                </span>
              );
            })()}
            {m && props.doubles && (() => {
              const r = moveReach(m);
              return r && <span className={`move-reach ${r.cls}`} title={r.title}>{r.label}</span>;
            })()}
            {m && <span className="move-pp" title={`${moves[m].pp} PP (before PP Ups)`}>{moves[m].pp} PP</span>}
          </button>
          <span className="move-dmg">
            {m && props.results[i]?.tripleKick && (() => {
              const t = props.results[i]!.tripleKick!;
              const pc = (x: number) => `${Math.round(x * 100)}%`;
              return (
                <select className="hits-sel" value={t.count} onChange={(e) => props.onHits(i, Number(e.target.value) === 3 ? null : Number(e.target.value))}
                  title={`How many hits to count (powers ${t.powers.join(", ")} in Inclement: the power rises 20 per hit). `
                    + (t.sure ? "Skill Link / No Guard: all 3 hits land." : `Each hit after the first checks accuracy again and a miss ends the move: once the first hit lands, 1 hit ${pc(t.odds[0])}, 2 hits ${pc(t.odds[1])}, 3 hits ${pc(t.odds[2])} (base accuracy)`)}>
                  {[1, 2, 3].map((n) => <option key={n} value={n}>×{n}</option>)}
                </select>
              );
            })()}
            {m && props.results[i]?.hits && props.results[i]!.rolls.length > 0 && (() => {
              const r = props.results[i]!;
              const skillLink = !props.attacker.gastroAcid && props.attacker.ability === "ABILITY_SKILL_LINK";
              if (moves[m].effect !== "EFFECT_MULTI_HIT" || skillLink) {
                const n = r.hits![0].count;
                return <span className="hits-fixed" title={`Hits ${n} times${skillLink ? " (Skill Link)" : ""}: the damage is for all ${n} hits`}>×{n}</span>;
              }
              return (
                <select className="hits-sel" value={props.setup.hitCounts?.[i] ?? ""}
                  onChange={(e) => props.onHits(i, e.target.value ? Number(e.target.value) : null)}
                  title="How many hits to count. 2–5: the game's odds (2 hits 1/6, 3 hits 1/3, 4 hits 1/4, 5 hits 1/4), so the damage runs from 2 low rolls to 5 high rolls and the KO chances weigh each count">
                  <option value="">×2–5</option>
                  {[2, 3, 4, 5].map((n) => <option key={n} value={n}>×{n}</option>)}
                </select>
              );
            })()}
            {m ? rangeText(props.results[i], props.defender) : "—"}
            {m && (() => {
              const max = props.attacker.stats.hp;
              const txt = (x: number) => `${pctOf(Math.abs(x), max)}`;
              const range = (d: [number, number]) => (d[0] === d[1] ? `${txt(d[0])}%` : `${txt(d[0])}–${txt(d[1])}%`);
              const d = drainOf(m, props.results[i], props.attacker, props.defender);
              const self = selfHpOf(m, props.results[i], props.attacker, props.defender, props.magicRoom);
              return (<>
                {d && (
                  <span className={`drain${d[0] < 0 ? " ooze" : ""}`}
                    title={`${d[0] < 0 ? "Liquid Ooze: loses" : "Heals"} ${Math.abs(d[0])}–${Math.abs(d[1])} HP of ${max} (capped by the target's HP left)`}>
                    {" "}{d[0] < 0 ? "loses" : "heals"} {range(d)}
                  </span>
                )}
                {self.map((x) => (
                  <span key={x.label} className={`drain${x.hp[1] < 0 ? " ooze" : ""}`} title={x.title}>
                    {" "}{x.label} {x.hp[1] < 0 ? "−" : "+"}{range(x.hp)}
                  </span>
                ))}
                {moveEffects(m, props.attacker, props.defender).map((f) => (
                  <span key={f.label} className={`move-fx fx-${f.kind}${f.self ? " self" : ""}${f.kind === "stat" ? (f.label.includes("▲") ? " up" : " down") : ""}`} title={f.title}>
                    {f.label}{f.chance !== null && <small>{f.chance}</small>}
                  </span>
                ))}
              </>);
            })()}
            {props.alts[i] && (
              <span className={`alt-dmg${props.alts[i]!.likely ? " likely" : ""}`}
                title={`${rangeText(props.alts[i]!.result, props.defender)} ${props.alts[i]!.tell}${props.alts[i]!.likely ? " (it does, with the current Speeds)" : ""}`}>
                {" "}/ {rangeText(props.alts[i]!.result, props.defender)} <i>{props.alts[i]!.tell}</i>
              </span>
            )}
          </span>
          {m && (
            <button className={`disable-btn${props.setup.disabled === m ? " on" : ""}`} onClick={() => props.onDisable(i)}
              title={props.setup.disabled === m
                ? "Disabled (Disable, Cursed Body): click to allow it again"
                : "Mark as disabled (Disable, Cursed Body). Only one move at a time, as in the game"}>
              ⊘
            </button>
          )}
          {m && props.results[i] && !props.results[i]!.fixed && props.results[i]!.rolls.length > 0 && (
            <button className={`crit-btn${props.setup.crits?.[i] ? " on" : ""}`} onClick={() => props.onCrit(i)}
              title={props.setup.crits?.[i] ? "Counted as a critical hit: click for a normal hit" : "Count it as a critical hit"}>
              crit {critPct(props.results[i]!.critChance)}
            </button>
          )}
        </div>
      ))}
    </div>
  );
}

// ---------- Opened from NuzDiary ----------

function HandoffBanner(p: { h: DecodedHandoff; box: BoxEntry[]; onImport: (replace: boolean) => void; onClose: () => void }) {
  const count = (s: string) => p.h.mons.filter((m) => m.state === s).length;
  const updates = p.h.mons.filter((m) => m.pid !== undefined && p.box.some((e) => e.pid === m.pid)).length;
  const ref = useRef<HTMLElement>(null);
  useEffect(() => { void ref.current?.scrollIntoView({ behavior: "smooth", block: "nearest" }); }, []);
  return (
    <section className="panel handoff" ref={ref}>
      <div className="line">
        <b>From {p.h.from ?? "NuzDiary"}{p.h.run ? `: ${p.h.run}` : ""}</b>
        {p.h.mons.length > 0 && (
          <span>
            {p.h.mons.length} Pokémon ({count("party")} in the party, {count("box")} in the box, {count("dead")} dead)
            {updates > 0 && <span className="muted"> · {updates} already saved here will be updated</span>}
          </span>
        )}
      </div>
      {p.h.errors.map((e, i) => <div key={i} className="small error">{e}</div>)}
      <div className="line">
        {p.h.mons.length > 0 && <button className="seg on" onClick={() => p.onImport(false)}>Add to my saved Pokémon</button>}
        {p.h.mons.length > 0 && p.box.length > 0 && (
          <button onClick={() => confirm(`Replace all ${p.box.length} saved Pokémon with the run's?`) && p.onImport(true)}>
            Replace my saved Pokémon
          </button>
        )}
        <button onClick={p.onClose}>{p.h.mons.length ? "Not now" : "Close"}</button>
      </div>
    </section>
  );
}

// ---------- The selected move's full result ----------

function MainResult(props: {
  attacker: Setup;
  defenderSetup: Setup;
  index: number;
  result: DamageResult | null;
  defender: Battler;
  battle: Battle;
  ctx: Ctx;
  others: (Battler | undefined)[];
}) {
  const r = props.result;
  if (!r || props.index < 0) return <section className="main-result muted">Pick a move above.</section>;
  const move = props.attacker.moves[props.index];
  const head = `${speciesLabel(props.attacker.species)} ${moves[move].name} vs. ${speciesLabel(props.defenderSetup.species)}`;
  if (!r.rolls.length) {
    return (
      <section className="main-result">
        <div className="main-line">{head}: {r.note ?? "no damage"}</div>
      </section>
    );
  }
  const max = props.defender.stats.hp;
  // Multi-hit moves: totals for all the hits (fewest hits × low roll to most hits × high roll); the rolls listed are per hit.
  const counts = r.hits?.map((h) => h.count) ?? [1];
  const minHits = Math.min(...counts), maxHits = Math.max(...counts);
  const lo = r.rolls[0] * minHits;
  const hi = r.rolls[r.rolls.length - 1] * maxHits;
  // Entry hazards on the defender's side count as it switching in: less HP, so no Sturdy / Focus Sash.
  const hz = entryHazardDamage(props.defender, props.battle.defenderSide, props.battle.field);
  // End-of-turn damage and healing (weather, status, Leftovers...) count between uses of the move.
  const res = endOfTurn(props.defender, props.battle.field, props.others);
  let ko = koSummary(r, props.defender, res);
  if (hz.damage > 0) {
    const after = { ...props.defender, hp: Math.max(0, props.defender.hp - hz.damage) };
    const what = listText(hz.parts);
    if (after.hp <= 0) ko = { best: 0, worst: 0, firstUseKo: 1, text: `${what} alone KO it` };
    else {
      const r2 = calculateDamage({ ...props.battle, defender: after }, move, props.ctx);
      // One "after ..." list: hazards first, then end-of-turn effects.
      const k = koSummary(r2, after, res.parts.length ? { ...res, parts: [...hz.parts, ...res.parts] } : undefined);
      ko = k && (res.parts.length ? k : { ...k, text: `${k.text} after ${what}` });
    }
  }
  // The other case: the normal hit when this one is a crit, and the crit otherwise.
  const isCrit = !!props.ctx.isCrit;
  const other = r.fixed ? null : calculateDamage(props.battle, move, { ...props.ctx, isCrit: !isCrit });
  const extras = [
    isCrit && "critical hit",
    r.hits && (r.hits.length > 1
      ? `${minHits}–${maxHits} hits (${r.hits.map((h) => `${h.count}: ${Math.round(h.chance * 100)}%`).join(", ")}), ${r.rolls[0]}–${r.rolls[r.rolls.length - 1]} per hit`
      : `${maxHits} hits of ${r.rolls[0]}–${r.rolls[r.rolls.length - 1]}`),
    r.tripleKick && `${r.tripleKick.count} hit${r.tripleKick.count > 1 ? "s" : ""} (power ${r.tripleKick.powers.join(" + ")}): ${r.tripleKick.perHit.map(([a, b]) => `${a}–${b}`).join(" + ")}`
      + (r.tripleKick.sure || r.tripleKick.count === 1 ? "" : `; all ${r.tripleKick.count} land ${Math.round((r.tripleKick.count === 3 ? r.tripleKick.odds[2] : 1 - r.tripleKick.odds[0]) * 100)}% of the time once the first hits`),
    other && other.rolls.length > 0 && `${isCrit ? "no crit" : "crit"} ${other.rolls[0] * minHits}–${other.rolls[other.rolls.length - 1] * maxHits}${r.hits ? " (all hits)" : ""} (${(r.critChance * 100).toFixed(1)}% crit chance)`,
    `${r.moveType}${r.fixed ? "" : `, ×${r.effectiveness}`}`,
    r.note,
  ].filter(Boolean);
  const rolls = r.rolls.length > 16 ? `${r.rolls[0]} … ${hi}, ${r.rolls.length} values` : r.rolls.join(", ");
  return (
    <section className="main-result">
      <div className="main-line">
        {head}: <b>{lo === hi ? lo : `${lo}–${hi}`}</b> ({lo === hi ? pctOf(lo, max) : `${pctOf(lo, max)} – ${pctOf(hi, max)}`}%)
        {ko?.text ? ` — ${ko.text}` : ""}
      </div>
      <div className="muted">{extras.join(" · ")}</div>
      <div className="rolls">Possible damage amounts{r.hits ? " per hit" : r.tripleKick && r.tripleKick.count > 1 ? " (all hits, same roll each)" : ""}: ({rolls})</div>
    </section>
  );
}

// ---------- Field ----------

// Weather, terrain and hazard pictures come from Showdown's effect sprites, loaded at runtime (none in the repo).
const FX = "https://play.pokemonshowdown.com/fx/";
function HazardStrip({ side }: { side: Side }) {
  const icons: { img: string; title: string }[] = [];
  if (side.stealthRock) icons.push({ img: "rock1.png", title: "Stealth Rock" }, { img: "rock1.png", title: "Stealth Rock" });
  for (let i = 0; i < (side.spikes ?? 0); i++) icons.push({ img: "caltrop.png", title: `Spikes ${side.spikes}` });
  for (let i = 0; i < (side.toxicSpikes ?? 0); i++) icons.push({ img: "poisoncaltrop.png", title: `Toxic Spikes ${side.toxicSpikes}` });
  if (side.stickyWeb) icons.push({ img: "web.png", title: "Sticky Web" });
  return (
    <div className="hazard-strip">
      {!icons.length && <span className="muted small">None</span>}
      {icons.map((h, i) => <img key={i} src={FX + h.img} alt={h.title} title={h.title} className={`hz hz-${h.img.split(".")[0]}`} />)}
    </div>
  );
}

// One side's hazards: the ones that hurt or slow whoever switches in on that side.
function HazardControls({ who, title, side, onSide }: { who: "mine" | "foe"; title: string; side: Side; onSide: (s: Side) => void }) {
  const set = <K extends keyof Side>(k: K, v: Side[K]) => onSide({ ...side, [k]: v });
  const layers = (k: "spikes" | "toxicSpikes", label: string, max: number) => (
    <div className="hz-row">
      <span>{label}</span>
      <span className="seg-group">
        {Array.from({ length: max + 1 }, (_, n) => (
          <button key={n} className={`seg${(side[k] ?? 0) === n ? " on" : ""}`} onClick={() => set(k, n)}>{n}</button>
        ))}
      </span>
    </div>
  );
  return (
    <div className={`hazard-side ${who}`}>
      <div className="hazard-side-title">{title}</div>
      <HazardStrip side={side} />
      <div className="hz-row">
        <span>Stealth Rock</span>
        <button className={`seg${side.stealthRock ? " on" : ""}`} onClick={() => set("stealthRock", !side.stealthRock)}>{side.stealthRock ? "On" : "Off"}</button>
      </div>
      {layers("spikes", "Spikes", 3)}
      {layers("toxicSpikes", "Toxic Spikes", 2)}
      <div className="hz-row">
        <span>Sticky Web</span>
        <button className={`seg${side.stickyWeb ? " on" : ""}`} onClick={() => set("stickyWeb", !side.stickyWeb)}>{side.stickyWeb ? "On" : "Off"}</button>
      </div>
    </div>
  );
}

function FieldPanel(p: {
  doubles: boolean;
  setDoubles: (v: boolean) => void;
  weather: WeatherKind;
  setWeather: (v: WeatherKind) => void;
  weatherSource: WeatherSource;
  setWeatherSource: (v: WeatherSource) => void;
  terrain: Terrain;
  setTerrain: (v: Terrain) => void;
  rooms: Rooms;
  setRooms: (v: Rooms) => void;
  playerSide: Side;
  enemySide: Side;
  onPlayerSide: (s: Side) => void;
  onEnemySide: (s: Side) => void;
}) {
  const room = (k: keyof Rooms, label: string) => (
    <Toggle label={label} value={!!p.rooms[k]} onChange={(v) => p.setRooms({ ...p.rooms, [k]: v })} />
  );
  return (
    <section className="panel field">
      <h2>Field</h2>
      <FieldScene weather={p.weather} terrain={p.terrain} trickRoom={!!p.rooms.trickRoom} inverse={!!p.rooms.inverse} />
      <Segmented value={p.doubles ? "d" : "s"} onChange={(v) => p.setDoubles(v === "d")}
        options={[{ value: "s", label: "Singles" }, { value: "d", label: "Doubles" }]} />
      <Segmented value={p.weather} onChange={(v) => p.setWeather(v as WeatherKind)}
        options={[
          { value: "none", label: "None" }, { value: "sun", label: "Sun" }, { value: "rain", label: "Rain" },
          { value: "sand", label: "Sand" }, { value: "hail", label: "Hail" }, { value: "strongWinds", label: "Winds" },
        ]} />
      {p.weather !== "none" && p.weather !== "strongWinds" && (
        <Segmented value={p.weatherSource} onChange={(v) => p.setWeatherSource(v as WeatherSource)}
          options={[
            { value: "move", label: "From a move" }, { value: "ability", label: "From an ability" },
            ...(p.weather === "sun" || p.weather === "rain" ? [{ value: "primal", label: "Primal" }] : []),
          ]} />
      )}
      <Segmented value={p.terrain} onChange={(v) => p.setTerrain(v as Terrain)}
        options={[
          { value: "none", label: "No terrain" }, { value: "electric", label: "Electric" }, { value: "grassy", label: "Grassy" },
          { value: "misty", label: "Misty" }, { value: "psychic", label: "Psychic" },
        ]} />
      <div className="toggles center-row">
        {room("trickRoom", "Trick Room")}
        {room("gravity", "Gravity")}
        {room("magicRoom", "Magic Room")}
        {room("wonderRoom", "Wonder Room")}
        <span title="The type chart turned around: super effective becomes not very effective and the other way round, and immunities become weaknesses (Tate & Liza turn this on by themselves)">
          {room("inverse", "Inverse battle")}
        </span>
      </div>
      <h3 className="hazards-title">Entry hazards</h3>
      <div className="hazard-split">
        <HazardControls who="mine" title="Your side" side={p.playerSide} onSide={p.onPlayerSide} />
        <HazardControls who="foe" title="Opponent's side" side={p.enemySide} onSide={p.onEnemySide} />
      </div>
    </section>
  );
}

// ---------- Trainer loader (opponent panel) ----------

function TrainerLoader({ onLoad, doubles, partner, split, setPartner, active, fainted, canFaint, onToggleFainted, difficulty, setDifficulty, trainerEvs, setTrainerEvs, playerLevel, setPlayerLevel, trainer, setTrainer, starter }: {
  onLoad: (trainer: string, party: Setup[], index: number, isDouble: boolean) => void;
  doubles: boolean;
  /** Two-trainer battle partner (loaded trainer only), and where its Pokémon start in the party. */
  partner?: string;
  split?: number;
  setPartner: (k: string | null) => void;
  /** Party indexes on the field. */
  active: number[];
  /** Fainted party indexes (when this trainer is the one loaded). */
  fainted: number[];
  canFaint: boolean;
  onToggleFainted: (i: number) => void;
  difficulty: string;
  setDifficulty: (d: string) => void;
  trainerEvs: boolean;
  setTrainerEvs: (v: boolean) => void;
  playerLevel: number;
  setPlayerLevel: (n: number) => void;
  trainer: string;
  setTrainer: (k: string) => void;
  /** Your starter, from your box. */
  starter?: Starter;
}) {
  const t = trainers[trainer];
  const saved = loadRivalPref();
  const rival: RivalPref = { rival: saved.rival, starter: starter ?? saved.starter };
  const nav = trainerNeighbours(trainer, rival);
  const pickTrainer = (k: string) => { rememberRival(k); setTrainer(k); };
  const navButton = (k: string | undefined, sign: string, word: string) => (
    <button className="icon trainer-nav" style={k ? undefined : { visibility: "hidden" }} disabled={!k}
      title={k ? `${word} in ${nav?.area}: ${trainerByKey.get(k)?.label}` : undefined} onClick={() => k && setTrainer(k)}>{sign}</button>
  );
  return (
    <div className="trainer">
      <div className="trainer-search-row">
        {nav && navButton(nav.prev, "‹", "Before")}
        <TrainerSearch value={trainer} onChange={pickTrainer} rival={rival} />
        {nav && navButton(nav.next, "›", "Next")}
      </div>
      {nav && <div className="muted small trainer-where">{nav.area} · trainer {nav.spot + 1} of {nav.count} on the way through</div>}
      <div className="line">
        <label className="inline" title="Trainers' levels scale from this. It follows the highest level in your planning area; you can also type it.">Level cap
          <input type="number" min={1} max={100} value={playerLevel} onChange={(e) => setPlayerLevel(clamp(+e.target.value, 1, 100))} />
        </label>
        <label className="inline">Difficulty
          <select value={difficulty} onChange={(e) => setDifficulty(e.target.value)}>
            {["Normal", "Hard", "Challenge", "Insanity"].map((v) => <option key={v}>{v}</option>)}
          </select>
        </label>
        <span title="EVs for everyone: trainers' preset spreads and your Pokémon's EVs. Inclement leaves them out on Normal difficulty.">
          <Toggle label={trainerEvs ? "EVs on" : "EVs off"} value={trainerEvs} onChange={setTrainerEvs} />
        </span>
        {t.double && <span className="tag">double battle</span>}
      </div>
      {canFaint && doubles && !t.double && (
        <div className="line partner-line">
          <span className="muted small" title="Two trainers fighting together (like Edwardo and Flint at Fortree's gym): each sends one Pokémon and brings up to 3">
            Partner trainer
          </span>
          <TrainerSearch value={partner ?? ""} onChange={(k) => setPartner(k)} placeholder="Two-trainer battle? Search the partner" />
          {partner && <button className="icon" onClick={() => setPartner(null)} title="No partner">×</button>}
        </div>
      )}
      {(partner && split !== undefined
        ? [{ key: trainer, start: 0, mons: t.party.slice(0, split), label: `${t.class} ${t.name} · slot A` },
           { key: partner, start: split, mons: trainers[partner].party.slice(0, 3), label: `${trainers[partner].class} ${trainers[partner].name} · slot B` }]
        : [{ key: trainer, start: 0, mons: t.party, label: "" }]
      ).map((g) => (
      <div key={g.key + g.start} className="party-group">
      {g.label && <div className="party-group-title small">{g.label}</div>}
      <div className="chips">
        {g.mons.map((mon, j) => {
          const i = g.start + j;
          const out = active.includes(i), dead = fainted.includes(i);
          return (
            <div key={i} className={`party-cell${dead ? " fainted" : ""}${out ? " out" : ""}`}
              onContextMenu={(e) => { if (canFaint) { e.preventDefault(); onToggleFainted(i); } }}>
              <button className="chip party-chip" title={canFaint ? "Send out (right-click: KO)" : "Send out"} onClick={() => {
                const party = t.party.map((m) => fromTrainerMon(m, playerLevel, trainerEvs, t.party));
                onLoad(trainer, party, i, t.double && !partner);
              }}>
                <span className="sprite-holder">
                  <Sprite key={mon.species} species={mon.species} />
                  {mon.item && <ItemIcon key={mon.item} item={mon.item} off={false} />}
                </span>
                <span>{speciesLabel(mon.species)}</span>
                <span className="muted small">{out ? "On the field" : `Lv${trainerMonLevel(mon, playerLevel)}`}</span>
              </button>
              {canFaint && (
                <button className="faint-btn" onClick={() => onToggleFainted(i)}
                  title={dead ? "Fainted: click to bring it back" : "Mark as fainted (the AI won't switch to it)"}>
                  {dead ? "Fainted" : "KO"}
                </button>
              )}
            </div>
          );
        })}
      </div>
      </div>
      ))}
    </div>
  );
}

/** The menu on the opponent's sprite at the top: it fainted, and who replaced it. */
function FaintMenu({ species, party, active, fainted, range, onReplace, onFaint, onClose }: {
  species: string; party: Setup[]; active: number[]; fainted: number[];
  /** The party indexes that can replace it (in a two-trainer battle, only its own trainer's). */
  range?: [number, number];
  onReplace: (j: number) => void; onFaint: () => void; onClose: () => void;
}) {
  const left = party.map((m, j) => ({ m, j }))
    .filter(({ j }) => !active.includes(j) && !fainted.includes(j) && (!range || (j >= range[0] && j < range[1])));
  return (
    <div className="party-menu" onMouseLeave={onClose}>
      <div className="small"><b>{speciesLabel(species)} fainted?</b>{left.length ? " Click who replaced it:" : " It was the last one."}</div>
      {left.length > 0 && (
        <div className="menu-mons">
          {left.map(({ m, j }) => (
            <button key={j} className="chip" onClick={() => onReplace(j)} title={`KO ${speciesLabel(species)}, send in ${speciesLabel(m.species)}`}>
              <Sprite key={m.species} species={m.species} /><span className="small">{speciesLabel(m.species)}</span>
            </button>
          ))}
        </div>
      )}
      <button onClick={onFaint}>Just mark it KO'd</button>
      <button className="icon" onClick={onClose} aria-label="Close">×</button>
    </div>
  );
}

/** The Pokémon at the level cap (above or below its own level, so every one is compared at the same level), evolved as far as it would be by then: level
 * evolutions up to that level, and others (stones, friendship, trade) assumed done. It stops at a branch (Eevee,
 * Wurmple) where we can't know which way it goes. */
export function atCap(s: Setup, cap: number): Setup {
  const level = cap;
  let out = { ...s, level };
  for (let i = 0; i < 4; i++) {
    const ok = (species[out.species]?.evos ?? []).filter(([method, lv]) => !method.startsWith("EVO_LEVEL") || lv <= level);
    const targets = [...new Set(ok.map((e) => e[2]))].filter((k) => species[k]);
    if (targets.length !== 1) break;
    out = evolveTo(out, targets[0]);
  }
  return out;
}

/** Another member of its line (Aron → Aggron), keeping level, build, HP and boosts; the ability keeps its slot. */
function evolveTo(s: Setup, k: string): Setup {
  const slot = Math.max(0, (species[s.species]?.abilities ?? []).indexOf(s.ability));
  const abilities = species[k].abilities ?? [];
  return { ...s, species: k, ability: abilities[slot] ?? abilities[0] ?? s.ability, baseAbility: undefined };
}

/** The held item's icon (PokeAPI's item sprites, loaded at runtime), or its initials if there's no picture. */
function ItemIcon({ item, off }: { item: string; off: boolean }) {
  const [failed, setFailed] = useState(false);
  const name = items[item]?.name ?? item;
  const file = item.replace(/^ITEM_/, "").toLowerCase().replace(/_/g, "-");
  const title = `${name}${off ? " (off)" : ""}`;
  return failed
    ? <span className={`item-icon text${off ? " off" : ""}`} title={title}>{name.split(/[\s-]+/).map((w) => w[0]).join("").slice(0, 2)}</span>
    : <img className={`item-icon${off ? " off" : ""}`} src={`https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/items/${file}.png`}
        alt={name} title={title} onError={() => setFailed(true)} />;
}

// ---------- Notes ----------

const NOTES_KEY = "inclement-calc.notes.v1";
const loadNotes = (): Record<string, string> => {
  try {
    const v = JSON.parse(localStorage.getItem(NOTES_KEY) ?? "{}");
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
};

/** Free notes for the fight, one per trainer, kept in this browser. */
function FightNotes({ trainer }: { trainer: string }) {
  const [notes, setNotes] = useState(loadNotes);
  const text = notes[trainer] ?? "";
  const write = (v: string) => {
    const next = { ...notes };
    if (v.trim()) next[trainer] = v;
    else delete next[trainer];
    setNotes(next);
    localStorage.setItem(NOTES_KEY, JSON.stringify(next));
  };
  const names = trainer.split("+").map((k) => trainers[k]).filter(Boolean).map((t) => `${t.class} ${t.name}`);
  return (
    <section className="panel notes">
      <h2>Notes{names.length ? `: ${names.join(" & ")}` : ""}</h2>
      <textarea value={text} onChange={(e) => write(e.target.value)} rows={5}
        placeholder="Your plan for this fight: leads, threats, what to switch into..." />
      <div className="muted small">Saved in this browser, one note per trainer.</div>
    </section>
  );
}

// ---------- One Pokémon ----------

/** Copies the whole board as one string (JSON, deflated, base64url) to paste into a bug report.
 * Read it back with: node scripts/decode-debug.mjs '<string>' */
function DebugButton({ getState }: { getState: () => unknown }) {
  const [done, setDone] = useState<"" | "ok" | "fail">("");
  const copy = async () => {
    try {
      const json = new TextEncoder().encode(JSON.stringify(getState()));
      const packed = new Uint8Array(await new Response(new Blob([json]).stream().pipeThrough(new CompressionStream("deflate-raw"))).arrayBuffer());
      let bin = "";
      for (let i = 0; i < packed.length; i += 0x8000) bin += String.fromCharCode(...packed.subarray(i, i + 0x8000));
      const text = "ICDBG1." + btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
      try { await navigator.clipboard.writeText(text); setDone("ok"); }
      catch { window.prompt("Copy this debug string:", text); setDone("ok"); }
    } catch { setDone("fail"); }
    setTimeout(() => setDone(""), 1800);
  };
  return (
    <button className={`debug-btn${done ? " " + done : ""}`} onClick={copy} aria-label="Copy board state for debugging"
      title="Copy the whole board state as a string, to send for debugging">
      {done === "ok" ? "✓" : done === "fail" ? "!" : "{}"}
    </button>
  );
}

/** Drag data type for swapping the two field Pokémon (not text/plain, so the saved-Pokémon areas ignore it). */
const SLOT_DRAG = "application/x-inclement-slot";

function MonPanel(props: {
  title: string;
  state: SideState;
  doubles: boolean;
  battler: Battler;
  onSel: (i: number) => void;
  onChange: (s: Setup) => void;
  onSide: (s: Side) => void;
  field: Field;
  /** The other battlers on the field (Cloud Nine / Air Lock). */
  others: (Battler | undefined)[];
  header?: ReactNode;
  /** EVs are left out of the calculation (Trainer EVs off). */
  evsOff?: boolean;
  /** Your side: the level cap, for the "Level up to" button. */
  levelCap?: number;
  /** Menu opened by clicking the selected Pokémon's sprite at the top (opponent: fainted / replacement). */
  spriteMenu?: (slot: number, close: () => void) => ReactNode;
  /** Doubles: dropping one field Pokémon on the other swaps them. */
  onSwap?: () => void;
  /** Shown under the Pokémon's details (your saved Pokémon). */
  footer?: ReactNode;
}) {
  const sel = props.doubles ? props.state.sel : 0;
  const s = props.state.slots[sel];
  const [spriteMenu, setSpriteMenu] = useState<number | null>(null);
  const [dragOver, setDragOver] = useState<number | null>(null);
  const canSwap = props.doubles && !!props.onSwap;
  const isSlotDrag = (e: React.DragEvent) => e.dataTransfer.types.includes(SLOT_DRAG);
  const nat = natureEffect(s.nature);
  const { onChange, battler } = props;
  const side = props.state.side;
  const set = <K extends keyof Setup>(k: K, v: Setup[K]) => onChange({ ...s, [k]: v });
  const sideSet = <K extends keyof Side>(k: K, v: Side[K]) => props.onSide({ ...side, [k]: v });
  const hazard = entryHazardDamage(battler, side, props.field);
  const residual = endOfTurn(battler, props.field, props.others);
  const firstTurn = residual.steps(1);
  const speedNow = battleSpeed(battler, side, props.field, props.others);
  const sp = species[s.species];
  const slotAbilities = [...new Set(sp.abilities.filter((a): a is string => !!a))];
  return (
    <section className={`panel mon ${props.title === "Opponent" ? "foe" : "mine"}`}>
      <h2>{props.title}</h2>
      {/* The Pokémon on the field; in doubles, click one to edit it. */}
      <div className="field-sprites">
        {props.state.slots.slice(0, props.doubles ? 2 : 1).map((m, i) => (
          <span key={i} className={`field-sprite-wrap${dragOver === i ? " drop-swap" : ""}`}
            draggable={canSwap}
            onDragStart={(e) => { e.dataTransfer.setData(SLOT_DRAG, `${props.title}|${i}`); e.dataTransfer.effectAllowed = "move"; }}
            onDragOver={(e) => { if (canSwap && isSlotDrag(e)) { e.preventDefault(); setDragOver(i); } }}
            onDragLeave={() => setDragOver(null)}
            onDrop={(e) => {
              setDragOver(null);
              const [who, from] = e.dataTransfer.getData(SLOT_DRAG).split("|");
              if (canSwap && who === props.title && Number(from) !== i) { e.preventDefault(); props.onSwap?.(); }
            }}>
            <button className={`field-sprite${props.doubles && i === sel ? " on" : ""}${props.spriteMenu ? " has-menu" : ""}`}
              disabled={!props.doubles && !props.spriteMenu}
              onClick={() => (props.doubles && i !== sel ? props.onSel(i) : props.spriteMenu && setSpriteMenu(spriteMenu === i ? null : i))}
              title={(props.spriteMenu && (!props.doubles || i === sel) ? `${speciesLabel(m.species)}: click if it fainted` : speciesLabel(m.species))
                + (canSwap ? " · drag onto the other to swap places" : "")}>
              <span className="sprite-holder">
                <Sprite key={m.species} species={m.species} />
                {m.item && <ItemIcon key={m.item} item={m.item} off={!!m.itemOff} />}
              </span>
              <span className="small">{props.doubles ? `${i ? "B" : "A"}: ` : ""}{speciesLabel(m.species)}</span>
            </button>
            {spriteMenu === i && props.spriteMenu?.(i, () => setSpriteMenu(null))}
          </span>
        ))}
      </div>
      {props.header}
      {(() => {
        // Its evolution line comes first: picking one of those keeps the build (Aron → Aggron to plan a fight).
        const line = evolutionLine(species[s.species]?.baseSpecies ?? s.species);
        return (
          <select className="wide species" value={s.species}
            onChange={(e) => onChange(line.includes(e.target.value) ? evolveTo(s, e.target.value) : { ...defaultSetup(e.target.value, s.moves), level: s.level })}>
            {line.length > 1 && (
              <optgroup label="Its evolution line (keeps the build)">
                {line.map((k) => <option key={`line-${k}`} value={k}>{speciesLabel(k)}</option>)}
              </optgroup>
            )}
            <optgroup label={line.length > 1 ? "All Pokémon" : "Pokémon"}>
              {speciesOptions.filter((o) => line.length < 2 || !line.includes(o.value)).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </optgroup>
          </select>
        );
      })()}
      <MegaButtons s={s} onChange={onChange} />
      <div className="line">
        <span className="types">{sp.types.map((t) => <TypeTag key={t} type={t} />)}</span>
        <label className="inline">Level
          <input type="number" min={1} max={100} value={s.level} onChange={(e) => set("level", clamp(+e.target.value, 1, 100))} />
        </label>
        {props.levelCap !== undefined && s.level !== props.levelCap && (
          <button className="level-cap-btn" onClick={() => set("level", props.levelCap!)}
            title="Set it to the level cap (the highest level in your planning area), e.g. to see it at the next fight">
            {s.level < props.levelCap ? "Level up" : "Set"} to Lv{props.levelCap}
          </button>
        )}
      </div>

      <table className="stats">
        <thead>
          <tr><th></th><th>Base</th><th>IVs</th><th>EVs</th><th></th><th></th></tr>
        </thead>
        <tbody>
          {STATS.map((k) => (
            <tr key={k} className={nat.up === k ? "nat-up" : nat.down === k ? "nat-down" : ""}>
              <th title={nat.up === k ? `Raised 10% by ${s.nature}` : nat.down === k ? `Lowered 10% by ${s.nature}` : undefined}>
                {STAT_LABEL[k]}{nat.up === k ? " ▲" : nat.down === k ? " ▼" : ""}
              </th>
              <td className="base">{sp.baseStats[k]}</td>
              <td><input type="number" min={0} max={31} value={s.ivs[k]}
                onChange={(e) => set("ivs", { ...s.ivs, [k]: clamp(+e.target.value, 0, 31) })} /></td>
              <td><input type="number" min={0} max={255} value={s.evs[k]} className={props.evsOff ? "evs-off" : ""}
                title={props.evsOff ? "EVs are off (Trainer EVs off): not counted" : undefined}
                onChange={(e) => set("evs", { ...s.evs, [k]: clamp(+e.target.value, 0, 255) })} /></td>
              <td className="stat">
                {k === "spe" && speedNow !== battler.stats.spe
                  ? <span title="Speed in battle: ability, weather, boosts, item, Tailwind, paralysis">{battler.stats.spe}<span className="speed-now"> → {speedNow}</span></span>
                  : battler.stats[k]}
              </td>
              <td>
                {k !== "hp" && (
                  <span className="stage-ctl">
                    <button className="step" disabled={s.stages[k] <= -6} title="Lower one stage"
                      onClick={() => set("stages", { ...s.stages, [k]: Math.max(-6, s.stages[k] - 1) })}>−</button>
                    <select value={s.stages[k]} onChange={(e) => set("stages", { ...s.stages, [k]: Number(e.target.value) })}
                      className={s.stages[k] > 0 ? "up" : s.stages[k] < 0 ? "down" : ""}>
                      {STAGES.map((v) => <option key={v} value={v}>{v > 0 ? `+${v}` : v === 0 ? "--" : v}</option>)}
                    </select>
                    <button className="step" disabled={s.stages[k] >= 6} title="Raise one stage"
                      onClick={() => set("stages", { ...s.stages, [k]: Math.min(6, s.stages[k] + 1) })}>+</button>
                  </span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <div className="form">
        <label>Nature
          <select value={s.nature} onChange={(e) => set("nature", e.target.value)}>
            {natureOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </label>
        <label>Ability
          <span className={`with-toggle${s.abilityOff ? " off" : ""}`}>
            <select value={s.ability} onChange={(e) => set("ability", e.target.value)}>
              {[...slotAbilities.map((a) => ({ value: a, label: abilities[a].name })), ...abilityOptions.filter((o) => !slotAbilities.includes(o.value))]
                .map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
            <button className={`seg onoff ${s.abilityOff ? "" : "on"}`} title="Turn the ability off (Gastro Acid, Neutralizing Gas...)"
              onClick={(e) => { e.preventDefault(); set("abilityOff", !s.abilityOff); }}>{s.abilityOff ? "Off" : "On"}</button>
          </span>
        </label>
        <label>Item
          <span className={`with-toggle${s.itemOff ? " off" : ""}`}>
            <select value={s.item} onChange={(e) => set("item", e.target.value)}>
              <option value="">(none)</option>
              {itemOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
            <button className={`seg onoff ${s.itemOff ? "" : "on"}`} disabled={!s.item} title="Turn the item off (used up, knocked off...)"
              onClick={(e) => { e.preventDefault(); set("itemOff", !s.itemOff); }}>{s.itemOff ? "Off" : "On"}</button>
          </span>
        </label>
        <label>Status
          <select value={s.status} onChange={(e) => set("status", e.target.value as Status)}>
            {(Object.keys(STATUS_LABEL) as Status[]).map((v) => <option key={v} value={v}>{STATUS_LABEL[v]}</option>)}
          </select>
        </label>
        <label title="Locked into one move by Encore">Encored
          <select value={s.encore && s.moves.includes(s.encore) ? s.encore : ""} onChange={(e) => set("encore", e.target.value || undefined)}>
            <option value="">No</option>
            {s.moves.filter(Boolean).map((m) => <option key={m} value={m}>Into {moves[m].name}</option>)}
          </select>
        </label>
      </div>

      <div className="line hp">
        <label className="inline">HP
          <input type="number" className="hp-flat" min={1} max={battler.stats.hp} value={battler.hp}
            onChange={(e) => set("hpPercent", hpToPercent(clamp(+e.target.value, 1, battler.stats.hp), battler.stats.hp))} />
          / {battler.stats.hp}
        </label>
        <label className="inline">
          <input type="number" min={1} max={100} step="any" value={Math.round(s.hpPercent * 10) / 10}
            onChange={(e) => set("hpPercent", clamp(+e.target.value, 0.1, 100))} /> %
        </label>
        <span className="hpbar"><span style={{ width: `${(battler.hp / battler.stats.hp) * 100}%` }}
          className={battler.hp * 2 > battler.stats.hp ? "" : battler.hp * 5 > battler.stats.hp ? "mid" : "low"} /></span>
      </div>

      <table className="movetable">
        <tbody>
          {s.moves.map((m, i) => (
            <tr key={i}>
              <td>
                <select className="wide" value={m} onChange={(e) => set("moves", s.moves.map((x, j) => (j === i ? e.target.value : x)))}>
                  <option value="">(No Move)</option>
                  {moveOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                </select>
              </td>
              <td className="bp">{m ? moves[m].power || "—" : ""}</td>
              <td className="mtype">{m ? <TypeTag type={moves[m].type} /> : ""}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <h3>This side of the field</h3>
      {hazard.damage > 0 && (
        <div className="muted small">
          Switching in costs {speciesLabel(s.species)} {hazard.damage} HP
          ({pctOf(hazard.damage, battler.stats.hp)}%, {hazard.parts.join(" + ")}). Damage results against it count this.
        </div>
      )}
      {residual.parts.length > 0 && (
        <div className="muted small">
          End of each turn:{" "}
          {residual.parts.map((name, i) => `${firstTurn[i] > 0 ? "−" : "+"}${Math.abs(firstTurn[i])} HP ${name}`).join(", ")}
          {residual.parts.includes("bad poison damage") ? " (bad poison grows each turn)" : ""}. KO results against it count this.
        </div>
      )}
      <div className="toggles">
        <span className="muted small">Screens etc.</span>
        <Toggle label="Reflect" value={!!side.reflect} onChange={(v) => sideSet("reflect", v)} />
        <Toggle label="Light Screen" value={!!side.lightScreen} onChange={(v) => sideSet("lightScreen", v)} />
        <Toggle label="Aurora Veil" value={!!side.auroraVeil} onChange={(v) => sideSet("auroraVeil", v)} />
        <Toggle label="Tailwind" value={!!side.tailwind} onChange={(v) => sideSet("tailwind", v)} />
        <Toggle label="Safeguard" value={!!side.safeguard} onChange={(v) => sideSet("safeguard", v)} />
        <Toggle label="Mist" value={!!side.mist} onChange={(v) => sideSet("mist", v)} />
        <Toggle label="Lucky Chant" value={!!side.luckyChant} onChange={(v) => sideSet("luckyChant", v)} />
      </div>

      <div className="toggles">
        <span className="muted small">Draining</span>
        <span title="Seeded: loses 1/8 of its max HP each turn, which heals the Pokémon facing it">
          <Toggle label="Leech Seeded" value={!!s.leechSeeded} onChange={(v) => set("leechSeeded", v)} />
        </span>
        <Toggle label="Ingrain" value={!!s.ingrain} onChange={(v) => set("ingrain", v)} />
        <Toggle label="Aqua Ring" value={!!s.aquaRing} onChange={(v) => set("aquaRing", v)} />
      </div>

      <details className="extras">
        <summary>Other conditions</summary>
        <div className="toggles">
          <Toggle label="Focus Energy" value={s.focusEnergy} onChange={(v) => set("focusEnergy", v)} />
          <Toggle label="Cursed" value={!!s.cursed} onChange={(v) => set("cursed", v)} />
        </div>
        <label className="inline">Damage taken (Counter, Metal Burst, Bide)
          <input type="number" min={0} max={9999} value={s.damageTaken} onChange={(e) => set("damageTaken", clamp(+e.target.value, 0, 9999))} />
        </label>
      </details>
      {props.footer}
    </section>
  );
}

// ---------- Footer: disclaimer and credits ----------

function Footer() {
  return (
    <footer className="footer">
      <p>
        Unofficial, non-commercial fan tool. Not affiliated with or endorsed by Nintendo, Game Freak, Creatures Inc. or
        The Pokémon Company. Pokémon and related names are their trademarks. No ROMs or game files are included or
        provided. <a href="#credits">Credits and licences</a>
      </p>
      <details id="credits">
        <summary>Credits and licences</summary>
        <ul>
          <li>
            <b>Pokémon Inclement Emerald</b> by BuffelSaft:{" "}
            <a href="https://github.com/BuffelSaft/pokeemerald">source</a>,{" "}
            <a href="https://www.pokecommunity.com/threads/457039">PokéCommunity thread</a> (with the hack's full credits).
          </li>
          <li>
            Built on <a href="https://github.com/pret/pokeemerald">pret/pokeemerald</a> and{" "}
            <a href="https://github.com/rh-hideout/pokeemerald-expansion">RHH pokeemerald-expansion</a>.
          </li>
          <li>
            The damage formula and AI here are our own code, reimplementing the hack's rules read from its source (no
            files or code copied). Game data on this page is extracted from that source.
          </li>
          <li>
            This calculator's code: MIT licence. Built with React and Vite (MIT) and TypeScript (Apache 2.0).
          </li>
          <li>No artwork is used.</li>
        </ul>
        <p>Authors who want something changed, credited differently or removed: please open an issue on this project.</p>
      </details>
    </footer>
  );
}
