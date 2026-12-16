// Your Pokémon, saved in the browser: import Showdown sets, mark each one as in the party, in the box or dead,
// and click one to put it on the field. Edits to a loaded Pokémon's build (level, moves, item...) save back.

import { useRef, useState } from "react";
import { decodeHandoff, type DecodedHandoff } from "./handoff.ts";
import { readSave, SaveError, type InclementSave } from "./saveFile.ts";
import type { Setup } from "./App.tsx";
import { exportSet, parseSets, type ImportedMon } from "./sets.ts";
import { Segmented, speciesLabel } from "./ui.tsx";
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
}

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
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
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

const TABS: { value: BoxState; label: string }[] = [
  { value: "party", label: "Team" },
  { value: "box", label: "Box" },
  { value: "dead", label: "Graveyard" },
];

/** The species' sprite, falling back to the base form's and then to its name. */
export function Sprite({ species: key }: { species: string }) {
  const urls = spriteUrls(key);
  const [i, setI] = useState(0);
  if (i >= urls.length) return <span className="sprite-name small">{speciesLabel(key)}</span>;
  return <img className="sprite" src={urls[i]} alt={speciesLabel(key)} loading="lazy" onError={() => setI(i + 1)} />;
}

const STATES = [
  { value: "party", label: "Party" },
  { value: "box", label: "Box" },
  { value: "dead", label: "Dead" },
];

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
  const [tab, setTab] = useState<BoxState>("party");
  const [messages, setMessages] = useState<string[]>([]);
  const { entries, onEntries } = props;
  const party = entries.filter((e) => e.state === "party");

  const setState = (id: string, state: BoxState) => {
    if (state === "party" && party.length >= PARTY_SIZE && !party.some((e) => e.id === id)) {
      setMessages([`The party already has ${PARTY_SIZE} Pokémon: move one to the box first.`]);
      return;
    }
    setMessages([]);
    onEntries(entries.map((e) => (e.id === id ? { ...e, state } : e)));
  };
  const remove = (e: BoxEntry) => {
    if (confirm(`Remove ${e.nickname ?? speciesLabel(e.setup.species)} from your saved Pokémon?`)) onEntries(entries.filter((x) => x.id !== e.id));
  };
  const doImport = () => {
    const r = parseSets(text);
    let room = PARTY_SIZE - party.length;
    const added: BoxEntry[] = r.mons.map((m) => ({
      id: newId(),
      nickname: m.nickname,
      state: room-- > 0 ? "party" : "box",
      setup: props.makeSetup(m),
    }));
    onEntries([...entries, ...added]);
    setMessages([`Added ${added.length} Pokémon${added.length ? " (the first free party spots first, then the box)" : ""}.`, ...r.errors]);
    if (!r.errors.length) setText("");
  };
  const doExport = (which: BoxEntry[]) => {
    setText(which.map((e) => exportSet(toImported(e))).join("\n\n"));
    setMessages([`${which.length} Pokémon in the text box: copy it from there.`]);
  };

  const lists: Record<BoxState, BoxEntry[]> = {
    party,
    box: entries.filter((e) => e.state === "box"),
    dead: entries.filter((e) => e.state === "dead"),
  };
  const active = entries.find((e) => e.id === props.activeId);
  const name = (e: BoxEntry) => (e.nickname ? `${e.nickname} (${speciesLabel(e.setup.species)})` : speciesLabel(e.setup.species));

  return (
    <div className="trainer box">
      <div className="line">
        <b>Saved Pokémon</b>
        <span className="muted small">saved in this browser</span>
      </div>
      <Segmented value={tab} onChange={(v) => setTab(v as BoxState)}
        options={TABS.map((t) => ({ value: t.value, label: `${t.label} ${lists[t.value].length}${t.value === "party" ? `/${PARTY_SIZE}` : ""}` }))} />
      <div className="sprite-grid">
        {lists[tab].map((e) => (
          <button key={e.id} className={`sprite-tile ${e.state}${e.id === props.activeId ? " active" : ""}`}
            onClick={() => props.onLoad(e)} title={`${name(e)}, Lv${e.setup.level}: put it on the field`}>
            <Sprite key={e.setup.species} species={e.setup.species} />
            <span className="small">Lv{e.setup.level}</span>
          </button>
        ))}
        {lists[tab].length === 0 && (
          <div className="muted small">
            {entries.length === 0 ? "Nothing saved yet: read your save file, import a Showdown export, or save the Pokémon you set up." : "None here."}
          </div>
        )}
      </div>
      {active && (
        <div className="box-row">
          <span className="box-name">{name(active)}</span>
          <Segmented value={active.state} onChange={(v) => setState(active.id, v as BoxState)} options={STATES} />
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
          <button onClick={() => doExport(party)} disabled={!party.length}>Export party</button>
          <button onClick={() => doExport(entries)} disabled={!entries.length}>Export all</button>
        </div>
      </details>
      {messages.map((m, i) => <div key={i} className={`small ${i > 0 ? "error" : "muted"}`}>{m}</div>)}
    </div>
  );
}
