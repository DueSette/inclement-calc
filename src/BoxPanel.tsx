// Your Pokémon, saved in the browser: import Showdown sets, mark each one as in the party, in the box or dead,
// and click one to put it on the field. Edits to a loaded Pokémon's build (level, moves, item...) save back.

import { useState } from "react";
import type { Setup } from "./App.tsx";
import { exportSet, parseSets, type ImportedMon } from "./sets.ts";
import { Segmented, speciesLabel } from "./ui.tsx";

export type BoxState = "party" | "box" | "dead";

export interface BoxEntry {
  id: string;
  nickname?: string;
  state: BoxState;
  /** The build only; battle state (HP, status, boosts) stays on the field. */
  setup: Setup;
}

const STORAGE_KEY = "inclement-calc.box.v1";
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
}) {
  const [text, setText] = useState("");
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

  const section = (title: string, list: BoxEntry[]) =>
    list.length > 0 && (
      <div className="box-section">
        <div className="muted small">{title}</div>
        {list.map((e) => (
          <div key={e.id} className={`box-row ${e.state}${e.id === props.activeId ? " active" : ""}`}>
            <button className="chip box-name" onClick={() => props.onLoad(e)} title="Put it on the field">
              {e.nickname ? `${e.nickname} (${speciesLabel(e.setup.species)})` : speciesLabel(e.setup.species)}{" "}
              <span className="muted">Lv{e.setup.level}</span>
            </button>
            <Segmented value={e.state} onChange={(v) => setState(e.id, v as BoxState)} options={STATES} />
            <button className="icon" onClick={() => remove(e)} title="Remove">×</button>
          </div>
        ))}
      </div>
    );

  return (
    <div className="trainer box">
      <div className="line">
        <b>Saved Pokémon</b>
        <span className="muted small">party {party.length}/{PARTY_SIZE}, saved in this browser</span>
      </div>
      {entries.length === 0 && <div className="muted small">Nothing saved yet: import a Showdown export below, or save the Pokémon you set up.</div>}
      {section("Party", party)}
      {section("Box", entries.filter((e) => e.state === "box"))}
      {section("Dead", entries.filter((e) => e.state === "dead"))}
      <div className="line">
        <button onClick={props.onSaveCurrent}>Save the one on the field</button>
      </div>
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
