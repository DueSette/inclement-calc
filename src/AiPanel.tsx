// "What will the AI do?": runs Inclement's AI on the current matchup (singles or doubles) and shows the odds of
// each choice.

import { useEffect, useMemo, useRef, useState } from "react";
import { moves, trainers } from "./data/inclement.ts";
import type { AiChoice, TurnPrediction } from "./ai/main.ts";
import type { Scenario, ScenarioMon } from "./ai/scenario.ts";
import type { AiRequest, AiResponse, Replacement } from "./ai/worker.ts";
import { Sprite } from "./BoxPanel.tsx";
import type { Side } from "./engine/battle.ts";
import { calcStats } from "./engine/stats.ts";
import type { Setup } from "./App.tsx";
import { Segmented, Toggle, speciesLabel } from "./ui.tsx";

export interface AiPanelProps {
  trainer: string;
  doubles: boolean;
  /** The trainer's whole party, and the party index in each opponent slot (-1 = not from the party). */
  enemyParty: Setup[];
  /** Party indexes that fainted: the AI can't switch to them. */
  enemyFainted: number[];
  enemyActive: [number, number];
  /** The opponent's Pokémon on the field, as edited on the page (they replace their party slots). */
  enemyOnField: [Setup, Setup];
  /** Which opponent to predict (0 = A, 1 = B). */
  aiSlot: number;
  onAiSlot: (i: number) => void;
  /** Put a party member on the field (outFainted: the one there now fainted). */
  onSendIn?: (partyIndex: number, outFainted: boolean) => void;
  /** Two-trainer battle: the partner (slot B's trainer) and where its Pokémon start in enemyParty. */
  trainerB?: string;
  partnerStart?: number;
  /** Filled with the AI's exact input and last answer, for the debug string. */
  debugRef?: { current: unknown };
  players: [Setup, Setup];
  /** Your other party members (not on the field, not dead). */
  bench?: Setup[];
  weather: Scenario["weather"];
  weatherSource: Scenario["weatherSource"];
  terrain: Scenario["terrain"];
  playerSide: Side;
  trickRoom?: boolean;
  inverse?: boolean;
  gravity?: boolean;
  enemySide: Side;
}

/** What the AI has seen of one of your Pokémon. */
interface Knowledge {
  abilityKnown: boolean;
  itemKnown: boolean;
  seen: string[];
  /** The last move it used ("" = none yet)... */
  lastMove: string;
  /** ...and which of the AI's field slots it landed on (0 = A, 1 = B, -1 = neither: missed, protected, or not
   *  aimed at the AI). Doubles only; in singles it hits the one opposing Pokémon. Undefined: the slot across. */
  hit?: number;
}
const noKnowledge = (): Knowledge => ({ abilityKnown: false, itemKnown: false, seen: [], lastMove: "" });

const moveName = (k: string) => moves[k]?.name ?? k;
const pct = (p: number) => (p >= 0.9995 ? "100%" : p < 0.0005 ? "<0.1%" : `${(p * 100).toFixed(1)}%`);

/** Rows that read the same (a spread move "aimed" at either foe) are one choice for the player. */
/** Rows with the same text add up; `sw` (party index of a switch, else -1) comes along. */
function mergeRows(rows: { text: string; p: number; sw?: number }[]) {
  const out = new Map<string, { p: number; sw: number }>();
  for (const r of rows) out.set(r.text, { p: (out.get(r.text)?.p ?? 0) + r.p, sw: r.sw ?? -1 });
  return [...out].map(([text, v]) => ({ text, p: v.p, sw: v.sw })).sort((a, b) => b.p - a.p);
}

function toScenarioMon(m: Setup): ScenarioMon {
  const hpMax = calcStats(m.species, m.level, m.ivs, m.evs, m.nature).hp;
  return {
    species: m.species, level: m.level, nature: m.nature, ivs: m.ivs, evs: m.evs,
    ability: m.abilityOff ? "ABILITY_NONE" : m.ability,
    item: m.itemOff ? null : m.item || null, moves: m.moves.filter(Boolean), hp: Math.max(1, Math.floor((hpMax * m.hpPercent) / 100)),
    status: m.status, stages: m.stages,
  };
}

export function AiPanel(props: AiPanelProps) {
  const [know, setKnow] = useState<[Knowledge, Knowledge]>(() => [noKnowledge(), noKnowledge()]);
  const [firstTurn, setFirstTurn] = useState(true);
  const [result, setResult] = useState<{ prediction?: TurnPrediction; replacement?: Replacement; error?: string; busy: boolean }>({ busy: false });

  const nSlots = props.doubles ? 2 : 1;
  const aiSlot = props.doubles ? props.aiSlot : 0;
  const aiBattler = aiSlot === 0 ? 1 : 3;
  const playerSlots = props.players.slice(0, nSlots);
  // Only moves the Pokémon still has count as seen.
  const knowledge = playerSlots.map((p, i) => {
    const own = p.moves.filter(Boolean);
    const k = know[i];
    return { ...k, seen: k.seen.filter((m) => own.includes(m)), lastMove: own.includes(k.lastMove) ? k.lastMove : "" };
  });
  // Which AI slot your slot i's last move landed on: always the one foe in singles; in doubles the chosen one,
  // by default the slot across; never a slot that's empty.
  const hitSlot = (k: Knowledge, i: number) => {
    if (!props.doubles) return 0;
    const s = k.hit ?? i;
    return s >= 0 && s < nSlots ? s : -1;
  };

  // Two-trainer battle: the game puts the first trainer's Pokémon in party slots 0-2 and the partner's in 3-5
  // (CreateNPCTrainerParty), and each AI only looks at its own three (GetAIPartyIndexes). Our party has the
  // partner's from partnerStart on, so indexes are mapped both ways; empty slots are fainted stand-ins.
  const split = props.trainerB ? props.partnerStart ?? props.enemyParty.length : undefined;
  const toSc = (i: number) => (split === undefined || i < split ? i : i - split + 3);
  const fromSc = (j: number) => (split === undefined || j < 3 ? j : j - 3 + split);
  const isRealSc = (j: number) => j >= 0 && (split === undefined ? j < props.enemyParty.length : j < 3 ? j < split : fromSc(j) < props.enemyParty.length);
  const { scenario, enemyParty } = useMemo(() => {
    // The trainer's party, with the Pokémon on the field as edited on the page.
    let party = props.enemyParty.map(toScenarioMon);
    if (split !== undefined) {
      const own = party.slice(0, split);
      while (own.length < 3) own.push({ ...party[0], hp: 0 });
      party = [...own, ...party.slice(split)];
    }
    for (const i of props.enemyFainted) if (party[toSc(i)]) party[toSc(i)] = { ...party[toSc(i)], hp: 0 };
    const active: number[] = [];
    for (let slot = 0; slot < nSlots; slot++) {
      let idx = props.enemyActive[slot] < 0 ? -1 : toSc(props.enemyActive[slot]);
      if (idx < 0 || idx >= party.length) {
        party.push(toScenarioMon(props.enemyOnField[slot]));
        idx = party.length - 1;
      } else {
        party[idx] = toScenarioMon(props.enemyOnField[slot]);
      }
      active.push(idx);
    }
    const lastMoves = ["MOVE_NONE", "MOVE_NONE", "MOVE_NONE", "MOVE_NONE"];
    knowledge.forEach((k, i) => k.lastMove && (lastMoves[i * 2] = k.lastMove));
    // The move that last landed on each AI battler and who used it (gLastLandedMoves / gLastHitBy): what the
    // absorber and bad-matchup switch checks read. Your slot B is listed second, so it wins if both hit the same one.
    const lastLanded = ["MOVE_NONE", "MOVE_NONE", "MOVE_NONE", "MOVE_NONE"];
    const lastHitBy = [0xff, 0xff, 0xff, 0xff];
    knowledge.forEach((k, i) => {
      const slot = hitSlot(k, i);
      if (!k.lastMove || slot < 0) return;
      lastLanded[slot * 2 + 1] = k.lastMove;
      lastHitBy[slot * 2 + 1] = i * 2;
    });
    // Encore: battler ids 0/2 are the player's slots, 1/3 the AI's. An Encored Pokémon last used that move.
    const encored = ["", "", "", ""];
    const enc = (m: Setup) => (m.encore && m.moves.includes(m.encore) ? m.encore : "");
    playerSlots.forEach((p, i) => (encored[i * 2] = enc(p)));
    for (let slot = 0; slot < nSlots; slot++) encored[slot * 2 + 1] = enc(props.enemyOnField[slot]);
    encored.forEach((m, b) => m && lastMoves[b] === "MOVE_NONE" && (lastMoves[b] = m));
    // Disable / Cursed Body: the move each battler can't use.
    const disabled = ["", "", "", ""];
    const dis = (m: Setup) => (m.disabled && m.moves.includes(m.disabled) ? m.disabled : "");
    playerSlots.forEach((p, i) => (disabled[i * 2] = dis(p)));
    for (let slot = 0; slot < nSlots; slot++) disabled[slot * 2 + 1] = dis(props.enemyOnField[slot]);
    const sc: Scenario = {
      doubles: props.doubles,
      player: { party: [...playerSlots, ...(props.bench ?? [])].slice(0, 6).map(toScenarioMon), active: playerSlots.map((_, i) => i), side: props.playerSide },
      enemy: { party, active, side: props.enemySide, trainer: props.trainer, trainerB: props.trainerB },
      weather: props.weather, weatherSource: props.weatherSource, terrain: props.terrain,
      trickRoom: props.trickRoom, gravity: props.gravity, inverse: props.inverse,
      knowledge: knowledge.map((k) => ({ abilityKnown: k.abilityKnown, itemKnown: k.itemKnown, seenMoves: k.seen })),
      lastMoves,
      lastLanded,
      lastHitBy,
      encored,
      disabled,
      turnsOut: firstTurn ? [0, 0, 0, 0] : [1, 1, 1, 1],
      battleTurn: firstTurn ? 0 : 1,
    };
    return { scenario: sc, enemyParty: party };
  }, [props, firstTurn, JSON.stringify(knowledge)]); // eslint-disable-line react-hooks/exhaustive-deps
  if (props.debugRef) props.debugRef.current = { scenario, firstTurn, knowledge, result };

  // One worker for the panel; only the latest request's answer is shown.
  const worker = useRef<Worker | null>(null);
  const lastId = useRef(0);
  useEffect(() => {
    const w = new Worker(new URL("./ai/worker.ts", import.meta.url), { type: "module" });
    w.onmessage = (e: MessageEvent<AiResponse>) => {
      if (e.data.id !== lastId.current) return;
      setResult(e.data.ok ? { prediction: e.data.prediction, replacement: e.data.replacement, busy: false } : { error: e.data.error, busy: false });
    };
    worker.current = w;
    return () => w.terminate();
  }, []);
  useEffect(() => {
    const id = ++lastId.current;
    setResult((r) => ({ ...r, busy: true }));
    const t = setTimeout(() => worker.current?.postMessage({ id, scenario, aiBattler } satisfies AiRequest), 150);
    return () => clearTimeout(t);
  }, [scenario, aiBattler]);

  const t = trainers[props.trainer];
  const tB = props.trainerB ? trainers[props.trainerB] : undefined;
  // Slot B belongs to the partner in a two-trainer battle.
  const owner = tB && aiSlot === 1 ? tB : t;
  const flagNames = [...new Set([...(t?.aiFlags ?? []), ...(tB?.aiFlags ?? [])])];
  const aiMon = props.enemyOnField[aiSlot];
  const targetName = (b: number) =>
    b === aiBattler ? "itself" : b % 2 === 1 ? `its partner ${speciesLabel(props.enemyOnField[b === 1 ? 0 : 1].species)}` : `your ${speciesLabel(props.players[b === 0 ? 0 : 1].species)}`;
  // Moves that don't pick a target say who they hit instead.
  const SPREAD: Record<string, string> = {
    MOVE_TARGET_BOTH: "both of yours",
    MOVE_TARGET_FOES_AND_ALLY: "everyone else",
    MOVE_TARGET_ALL_BATTLERS: "everyone",
    MOVE_TARGET_OPPONENTS_FIELD: "your side",
    MOVE_TARGET_USER: "itself",
    MOVE_TARGET_RANDOM: "a random one of yours",
  };
  const choiceText = (c: AiChoice) =>
    c.kind === "move"
      ? `${moveName(c.move)}${props.doubles ? ` → ${SPREAD[moves[c.move]?.target] ?? targetName(c.target)}` : ""}`
      : c.kind === "switch"
        ? `Switch to ${speciesLabel(enemyParty[c.partyIndex]?.species ?? "?")}${c.reason === "all moves bad" ? " (all its moves scored low)" : ""}`
        : `Use ${c.item.replace("ITEM_", "").replaceAll("_", " ").toLowerCase()}`;
  const setK = (i: number, k: Partial<Knowledge>) =>
    setKnow((ks) => ks.map((x, j) => (j === i ? { ...x, ...k } : x)) as [Knowledge, Knowledge]);

  const p = result.prediction;
  return (
    <section className="panel ai">
      <h2>What will {owner?.name ?? "the AI"}'s {speciesLabel(aiMon.species)} do?</h2>
      {props.doubles && (
        <Segmented value={String(aiSlot)} onChange={(v) => props.onAiSlot(Number(v))}
          options={props.enemyOnField.map((m, i) => ({ value: String(i), label: `${i ? "B" : "A"}: ${speciesLabel(m.species)}` }))} />
      )}

      {result.error && <p className="error">AI error: {result.error}</p>}
      {p ? (
        <div className={result.busy ? "busy" : ""}>
          <table className="odds">
            <tbody>
              {mergeRows(p.choices.map((c) => ({ text: choiceText(c.choice), p: c.p, sw: c.choice.kind === "switch" ? c.choice.partyIndex : -1 }))).map((c, i) => (
                <tr key={i} className={isRealSc(c.sw) && props.onSendIn ? "clickable" : ""}
                  title={isRealSc(c.sw) ? "Click when it switches: puts it on the field" : undefined}
                  onClick={() => isRealSc(c.sw) && props.onSendIn?.(fromSc(c.sw), false)}>
                  <td className="bar-cell">
                    <span className="bar" style={{ width: `${Math.max(2, c.p * 100)}%` }} />
                    <span className="bar-label">{pct(c.p)}</span>
                  </td>
                  <td>{c.text}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="muted small">
            {p.method === "exact"
              ? p.runs === 1 ? "Exact: the AI has no random choice here." : `Exact odds (${p.runs} combinations of the AI's random rolls).`
              : `Estimated from ${p.runs} simulated turns (too many random combinations to count exactly): about ±${Math.ceil(100 / Math.sqrt(p.runs))}%.`}
          </p>
          {result.replacement && (
            <div className="next-in">
              <b>If {speciesLabel(aiMon.species)} faints, next in:</b>
              {result.replacement.length === 0 ? (
                <span className="muted"> nobody: it's the last one.</span>
              ) : (
                <div className="next-list">
                  {result.replacement.map((r) => {
                    const m = enemyParty[r.partyIndex];
                    return m && (
                      <button key={r.partyIndex} className="next-mon" title={`Lv${m.level}: click when ${speciesLabel(aiMon.species)} faints to send this one in`}
                        disabled={!isRealSc(r.partyIndex) || !props.onSendIn}
                        onClick={() => props.onSendIn?.(fromSc(r.partyIndex), true)}>
                        <Sprite key={m.species} species={m.species} />
                        <span>{speciesLabel(m.species)}</span>
                        {result.replacement!.length > 1 && <span className="muted small">{pct(r.p)}</span>}
                      </button>
                    );
                  })}
                </div>
              )}
              <div className="muted small">Inclement's choice after a faint, against the Pokémon you have on the field now.</div>
            </div>
          )}
          <details>
            <summary>Move scores</summary>
            <table className="scores">
              <thead><tr><th>Move</th><th>AI's damage</th><th>Final score (odds)</th></tr></thead>
              <tbody>
                {p.moveScores.filter((m) => m.move !== "MOVE_NONE").map((m, i) => (
                  <tr key={i}>
                    <td>{moveName(m.move)}</td>
                    <td className="num">{m.simulatedDmg || "—"}</td>
                    <td>{[...m.scores].sort((a, b) => b[1] - a[1]).map(([s, q]) => `${s} (${pct(q)})`).join(", ") || "not scored"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="muted small">
              Moves start at 100; the highest score wins and ties are broken at random.
              {props.doubles && " Shown for the target the AI chose last."}
            </p>
          </details>
        </div>
      ) : (
        result.busy && <p className="muted">Thinking…</p>
      )}

      <h3>What the AI knows</h3>
      <div className="toggles">
        <Toggle label="Its first turn out" value={firstTurn} onChange={setFirstTurn} />
      </div>
      {playerSlots.map((pm, i) => {
        const own = pm.moves.filter(Boolean);
        const k = knowledge[i];
        return (
          <div key={i} className="know">
            <div className="know-title">Your {speciesLabel(pm.species)}</div>
            <div className="toggles">
              <Toggle label="Ability seen" value={k.abilityKnown} onChange={(v) => setK(i, { abilityKnown: v })} />
              <Toggle label="Item seen" value={k.itemKnown} onChange={(v) => setK(i, { itemKnown: v })} />
            </div>
            {own.length > 0 && (
              <div className="toggles">
                <span className="muted small">Moves seen:</span>
                {own.map((m) => (
                  <Toggle key={m} label={moveName(m)} value={k.seen.includes(m)}
                    onChange={(v) => setK(i, { seen: v ? [...k.seen, m] : k.seen.filter((x) => x !== m) })} />
                ))}
              </div>
            )}
            <label className="inline small">Last move it used
              <select value={k.lastMove} onChange={(e) => setK(i, { lastMove: e.target.value })}>
                <option value="">none</option>
                {own.map((m) => <option key={m} value={m}>{moveName(m)}</option>)}
              </select>
            </label>
            {props.doubles && k.lastMove && (
              <label className="inline small"> and it hit
                <select value={String(hitSlot(k, i))} onChange={(e) => setK(i, { hit: Number(e.target.value) })}>
                  {props.enemyOnField.map((m, s) => <option key={s} value={s}>{`${s ? "B" : "A"}: ${speciesLabel(m.species)}`}</option>)}
                  <option value="-1">neither of them</option>
                </select>
              </label>
            )}
          </div>
        );
      })}
      <p className="muted small">
        AI flags{tB ? ` (${t?.name} and ${tB.name} together, as the game does)` : ""}: {flagNames.map((f) => f.replace("AI_FLAG_", "").toLowerCase().replaceAll("_", " ")).join(", ")}.
        No Inclement trainer carries bag items, so the AI never uses Potions or X items.
      </p>
    </section>
  );
}
