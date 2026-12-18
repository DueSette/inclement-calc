// Your Pokémon, saved in the browser: import Showdown sets, mark each one as in the party, in the box or dead,
// and click one to put it on the field. Edits to a loaded Pokémon's build (level, moves, item...) save back.

import { useRef, useState, type DragEvent } from "react";
import { decodeHandoff, type DecodedHandoff } from "./handoff.ts";
import { readSave, SaveError, type InclementSave } from "./saveFile.ts";
import type { Setup } from "./App.tsx";
import { exportSet, parseSets, type ImportedMon } from "./sets.ts";
import { speciesLabel } from "./ui.tsx";
import { moves } from "./data/inclement.ts";

const moveName = (m: string) => moves[m]?.name ?? m;
import { spriteUrls } from "./sprites.ts";

export type BoxState = "party" | "box" | "dead";

export interface BoxEntry {
  id: string;
  nickname?: string;
  state: BoxState;
  /** The save's personality value, for Pokémon that came from NuzDiary: the next import updates this entry. */
  pid?: number;
  /** The build only; battle state (HP, status, boosts) stays on the field. */
  setup: Setup;
  /** In the planning area: the Pokémon you're considering for the fight. The AI sees them as your party. */
  planned?: boolean;
}

/** How a saved Pokémon (at the level cap, evolved) holds up against the enemy on display. */
export interface DefenseScore {
  /** Most damage any of the enemy's moves does (highest roll), as % of its max HP. */
  pct: number;
  move: string;
  /** The form and level it was rated at. */
  species: string;
  level: number;
}

/** The planning area: living Pokémon marked as planned. */
export const plannedOf = (entries: BoxEntry[]) =>
  // Entries saved before the planning area existed have no flag: their party stands in for it.
  entries.some((e) => "planned" in e)
    ? entries.filter((e) => e.planned && e.state !== "dead")
    : entries.filter((e) => e.state === "party");

const STORAGE_KEY = "inclement-calc.box.v1";
const GRAVEYARD_KEY = "inclement-calc.graveyard-boxes.v1";
function loadGraveyard(): number[] {
  try {
    const v = JSON.parse(localStorage.getItem(GRAVEYARD_KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x) => typeof x === "number") : [];
  } catch {
    return [];
  }
}
function saveGraveyard(boxes: number[]) {
  try {
    localStorage.setItem(GRAVEYARD_KEY, JSON.stringify(boxes));
  } catch {
    // ignore
  }
}
export const PARTY_SIZE = 6;

export function loadBox(): BoxEntry[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const parsed: BoxEntry[] = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(parsed)) return [];
    // Saved before the planning area existed: start it with the party.
    if (!parsed.some((e) => "planned" in e)) return parsed.map((e) => ({ ...e, planned: e.state === "party" }));
    return parsed;
  } catch {
    return [];
  }
}
export function saveBox(entries: BoxEntry[]) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(entries));
  } catch {
    // Storage full or blocked (private mode): the box just won't survive a reload.
  }
}

export const newId = () => Math.random().toString(36).slice(2, 10);

export function toImported(e: BoxEntry): ImportedMon {
  const s = e.setup;
  return { nickname: e.nickname, species: s.species, level: s.level, nature: s.nature, ability: s.ability, item: s.item, ivs: s.ivs, evs: s.evs, moves: s.moves };
}


/** The species' sprite, falling back to the base form's and then to its name. */
export function Sprite({ species: key }: { species: string }) {
  const urls = spriteUrls(key);
  const [i, setI] = useState(0);
  if (i >= urls.length) return <span className="sprite-name small">{speciesLabel(key)}</span>;
  return <img className="sprite" src={urls[i]} alt={speciesLabel(key)} loading="lazy" onError={() => setI(i + 1)} />;
}


export function BoxPanel(props: {
  entries: BoxEntry[];
  onEntries: (e: BoxEntry[]) => void;
  /** Id of the box Pokémon on the selected field slot, if any. */
  activeId?: string;
  onLoad: (e: BoxEntry) => void;
  /** Save the Pokémon on the selected field slot as a new box entry. */
  onSaveCurrent: () => void;
  makeSetup: (m: ImportedMon) => Setup;
  /** A save was read and its graveyard boxes chosen: ask to import it (and use its difficulty and top level). */
  onSaveFile: (h: DecodedHandoff, difficulty: string, highestLevel: number) => void;
  /** Ratings against the enemy on display, for the "best defenders" sort. */
  defense?: { against: string; byId: Record<string, DefenseScore> };
}) {
  const fileInput = useRef<HTMLInputElement>(null);
  const [save, setSave] = useState<{ name: string; data: InclementSave } | null>(null);
  const [graveyard, setGraveyard] = useState<number[]>(loadGraveyard);
  const readFile = async (file: File) => {
    try {
      const data = readSave(new Uint8Array(await file.arrayBuffer()));
      setSave({ name: file.name, data });
      setMessages([]);
    } catch (e) {
      setMessages(["", e instanceof SaveError ? e.message : `Couldn't read ${file.name}.`]);
    }
  };
  const importSave = () => {
    if (!save) return;
    const s = save.data;
    const all = [
      ...s.party.map((m) => ({ ...m, state: "party" as const })),
      ...s.boxes.flatMap((list, i) => list.map((m) => ({ ...m, state: graveyard.includes(i + 1) ? ("dead" as const) : ("box" as const) }))),
    ];
    const h = decodeHandoff({ v: 1, mons: all });
    h.from = "your save file";
    h.run = `${s.trainer}, ${save.name}`;
    if (s.unknown) h.errors.push(`${s.unknown} Pokémon have species numbers Inclement doesn't use (is this another game's save?).`);
    saveGraveyard(graveyard);
    const top = Math.max(0, ...all.filter((m) => m.state !== "dead").map((m) => m.level));
    props.onSaveFile(h, s.difficulty, top);
    setSave(null);
  };
  const [text, setText] = useState("");
  const [messages, setMessages] = useState<string[]>([]);
  const [over, setOver] = useState<"plan" | "all" | "dead" | null>(null);
  const [sortDef, setSortDef] = useState(false);
  const { entries, onEntries } = props;
  const planned = plannedOf(entries);

  const update = (id: string, change: Partial<BoxEntry>) => {
    setMessages([]);
    // First change on entries from before the planning area: give them all their flag (the party) first.
    const base = entries.some((e) => "planned" in e) ? entries : entries.map((e) => ({ ...e, planned: e.state === "party" }));
    onEntries(base.map((e) => (e.id === id ? { ...e, ...change } : e)));
  };
  const plan = (id: string, on: boolean) => update(id, { planned: on });
  const setDead = (id: string, dead: boolean) => {
    const e = entries.find((x) => x.id === id);
    if (!e) return;
    update(id, dead ? { state: "dead", planned: false } : { state: e.state === "dead" ? "box" : e.state });
  };
  const remove = (e: BoxEntry) => {
    if (confirm(`Remove ${e.nickname ?? speciesLabel(e.setup.species)} from your saved Pokémon?`)) onEntries(entries.filter((x) => x.id !== e.id));
  };
  const doImport = () => {
    const r = parseSets(text);
    let room = PARTY_SIZE - planned.length;
    const added: BoxEntry[] = r.mons.map((m) => ({
      id: newId(),
      nickname: m.nickname,
      state: "box",
      planned: room-- > 0,
      setup: props.makeSetup(m),
    }));
    onEntries([...entries, ...added]);
    setMessages([`Added ${added.length} Pokémon${added.length ? " (into the planning area while it has room)" : ""}.`, ...r.errors]);
    if (!r.errors.length) setText("");
  };
  const doExport = (which: BoxEntry[]) => {
    setText(which.map((e) => exportSet(toImported(e))).join("\n\n"));
    setMessages([`${which.length} Pokémon in the text box: copy it from there.`]);
  };

  const def = props.defense;
  const score = (e: BoxEntry) => def?.byId[e.id];
  const aliveSaved = entries.filter((e) => e.state !== "dead");
  // Sorted: least damage taken first (unrated ones last, in saved order).
  const alive = sortDef && def
    ? [...aliveSaved].sort((a, b) => (score(a)?.pct ?? Infinity) - (score(b)?.pct ?? Infinity))
    : aliveSaved;
  const dead = entries.filter((e) => e.state === "dead");
  const active = entries.find((e) => e.id === props.activeId);
  const name = (e: BoxEntry) => (e.nickname ? `${e.nickname} (${speciesLabel(e.setup.species)})` : speciesLabel(e.setup.species));

  // Drag and drop: tiles carry their id; each area takes what's dropped on it.
  const dropZone = (zone: "plan" | "all" | "dead", onDrop: (id: string) => void) => ({
    onDragOver: (ev: DragEvent) => { ev.preventDefault(); ev.dataTransfer.dropEffect = "move"; setOver(zone); },
    onDragLeave: () => setOver((o) => (o === zone ? null : o)),
    onDrop: (ev: DragEvent) => { ev.preventDefault(); setOver(null); const id = ev.dataTransfer.getData("text/plain"); if (id) onDrop(id); },
  });
  const tile = (e: BoxEntry, where: "plan" | "all" | "dead") => (
    <button key={e.id} draggable
      onDragStart={(ev) => { ev.dataTransfer.setData("text/plain", e.id); ev.dataTransfer.effectAllowed = "move"; }}
      className={`sprite-tile ${e.state}${e.id === props.activeId ? " active" : ""}${where === "all" && e.planned ? " planned" : ""}`}
      onClick={() => props.onLoad(e)}
      onDoubleClick={() => (where === "all" ? plan(e.id, !e.planned) : where === "plan" ? plan(e.id, false) : undefined)}
      title={`${name(e)}, Lv${e.setup.level}: click to put it on the field${where === "all" ? (e.planned ? "; it's in the planning area" : "; drag it (or double-click) into the planning area") : where === "plan" ? "; drag it out (or double-click) to take it out" : ""}`}>
      <Sprite key={e.setup.species} species={e.setup.species} />
      <span className="small">Lv{e.setup.level}</span>
      {where === "all" && sortDef && score(e) && (() => {
        const sc = score(e)!;
        const cls = sc.pct >= 100 ? "ko" : sc.pct >= 50 ? "heavy" : sc.pct >= 25 ? "mid" : "light";
        return (
          <span className={`def-badge ${cls}`}
            title={`As ${speciesLabel(sc.species)} Lv${sc.level}: ${sc.move ? `${moveName(sc.move)} does up to ${sc.pct.toFixed(1)}%` : "no damaging move hits it"}`}>
            {sc.pct >= 100 ? "KO" : `${Math.round(sc.pct)}%`}
          </span>
        );
      })()}
      {where === "plan" && (
        <span className="tile-x" role="button" title="Take it out of the planning area"
          onClick={(ev) => { ev.stopPropagation(); plan(e.id, false); }}>×</span>
      )}
    </button>
  );

  return (
    <div className="trainer box">
      <div className="line">
        <b>Saved Pokémon</b>
        <span className="muted small">saved in this browser</span>
      </div>

      <div className={`plan-zone${over === "plan" ? " over" : ""}`} {...dropZone("plan", (id) => { const e = entries.find((x) => x.id === id); update(id, e?.state === "dead" ? { state: "box", planned: true } : { planned: true }); })}>
        <div className="zone-title">
          <b>Planning</b>
          <span className={`muted small${planned.length > PARTY_SIZE ? " warn" : ""}`}>
            {planned.length} Pokémon{planned.length > PARTY_SIZE ? `: the AI sees the first ${PARTY_SIZE} as your party` : planned.length ? ": the AI sees these as your party" : ""}
          </span>
        </div>
        <div className="sprite-grid">
          {planned.map((e) => tile(e, "plan"))}
          {planned.length === 0 && <div className="muted small drop-hint">Drag Pokémon here from below (or double-click them) to plan the fight.</div>}
        </div>
      </div>

      <div className={`all-zone${over === "all" ? " over" : ""}`} {...dropZone("all", (id) => { const e = entries.find((x) => x.id === id); update(id, e?.state === "dead" ? { state: "box", planned: false } : { planned: false }); })}>
        <div className="zone-title">
          <b>All Pokémon</b><span className="muted small">{alive.length} alive</span>
          {def && (
            <button className={`seg sort-btn${sortDef ? " on" : ""}`} onClick={() => setSortDef(!sortDef)}
              title={`Sort by the most damage ${speciesLabel(def.against)}'s moves would do to each one, rated at the level cap and evolved as it would be by then`}>
              {sortDef ? `Best defenders vs ${speciesLabel(def.against)}` : "Sort: saved order"}
            </button>
          )}
        </div>
        <div className="sprite-grid">
          {alive.map((e) => tile(e, "all"))}
          {alive.length === 0 && (
            <div className="muted small">
              {entries.length === 0 ? "Nothing saved yet: read your save file, import a Showdown export, or save the Pokémon you set up." : "None alive."}
            </div>
          )}
        </div>
      </div>

      <details className={`grave-zone${over === "dead" ? " over" : ""}`} {...dropZone("dead", (id) => setDead(id, true))}>
        <summary>Graveyard <span className="muted small">{dead.length}</span></summary>
        <div className="sprite-grid">
          {dead.map((e) => tile(e, "dead"))}
          {dead.length === 0 && <div className="muted small">Nobody yet. Drop a Pokémon here to mark it dead.</div>}
        </div>
      </details>

      {active && (
        <div className="box-row">
          <span className="box-name">{name(active)}</span>
          {active.state !== "dead" && (
            <button className={`seg${active.planned ? " on" : ""}`} onClick={() => plan(active.id, !active.planned)}>
              {active.planned ? "In planning" : "Add to planning"}
            </button>
          )}
          <button className={`seg${active.state === "dead" ? " on" : ""}`} onClick={() => setDead(active.id, active.state !== "dead")}>
            {active.state === "dead" ? "Dead" : "Mark dead"}
          </button>
          <button className="icon" onClick={() => remove(active)} title="Remove">×</button>
        </div>
      )}
      <div className="line">
        <button onClick={() => fileInput.current?.click()}>Read save file…</button>
        <button onClick={props.onSaveCurrent}>Save the one on the field</button>
        <input ref={fileInput} type="file" accept=".sav,.srm,.sa1,.fla" hidden
          onChange={(e) => { const f = e.target.files?.[0]; if (f) readFile(f); e.target.value = ""; }} />
      </div>
      {save && (
        <div className="save-pick">
          <div><b>{save.data.trainer}</b>'s save · {save.data.difficulty} difficulty · {save.data.party.length} in the party</div>
          <div className="muted small">Tick the PC boxes where you put dead Pokémon (remembered for next time):</div>
          <div className="toggles">
            {save.data.boxes.map((list, i) => list.length > 0 && (
              <button key={i} className={`seg ${graveyard.includes(i + 1) ? "on" : ""}`}
                onClick={() => setGraveyard((g) => (g.includes(i + 1) ? g.filter((x) => x !== i + 1) : [...g, i + 1]))}>
                Box {i + 1} ({list.length})
              </button>
            ))}
          </div>
          <div className="line">
            <button className="seg on" onClick={importSave}>Continue</button>
            <button onClick={() => setSave(null)}>Cancel</button>
          </div>
        </div>
      )}
      <details className="extras">
        <summary>Import / export (Showdown format)</summary>
        <textarea className="import" rows={8} value={text} onChange={(e) => setText(e.target.value)}
          placeholder={"Kingdra @ Leftovers\nAbility: Swift Swim\nLevel: 40\nModest Nature\n- Surf\n- Dragon Pulse"} />
        <div className="line">
          <button onClick={doImport} disabled={!text.trim()}>Add to my Pokémon</button>
          <button onClick={() => doExport(planned)} disabled={!planned.length}>Export planning</button>
          <button onClick={() => doExport(entries)} disabled={!entries.length}>Export all</button>
        </div>
      </details>
      {messages.map((m, i) => <div key={i} className={`small ${i > 0 ? "error" : "muted"}`}>{m}</div>)}
    </div>
  );
}
