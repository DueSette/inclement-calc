import { useMemo, useState } from "react";
import { calculate, Generations, Move, Pokemon } from "@smogon/calc";

// Placeholder data: Smogon's Gen 8 data until Inclement's own data (build step 2) replaces it.
const gen = Generations.get(8);
const speciesNames = [...gen.species].map((s) => s.name).sort();
const moveNames = [...gen.moves].map((m) => m.name).filter((n) => n !== "(No Move)").sort();

export default function App() {
  const [attacker, setAttacker] = useState("Swampert");
  const [defender, setDefender] = useState("Metagross");
  const [move, setMove] = useState("Earthquake");
  const [level, setLevel] = useState(50);

  const result = useMemo(() => {
    try {
      const r = calculate(
        gen,
        new Pokemon(gen, attacker, { level }),
        new Pokemon(gen, defender, { level }),
        new Move(gen, move),
      );
      return r.fullDesc();
    } catch (e) {
      return `Can't calculate: ${(e as Error).message}`;
    }
  }, [attacker, defender, move, level]);

  return (
    <main>
      <h1>Inclement Emerald Calc</h1>
      <p className="note">Skeleton: Smogon's Gen 8 data for now, not Inclement's yet.</p>
      <div className="row">
        <Pick label="Attacker" value={attacker} options={speciesNames} onChange={setAttacker} />
        <Pick label="Move" value={move} options={moveNames} onChange={setMove} />
        <Pick label="Defender" value={defender} options={speciesNames} onChange={setDefender} />
        <label>
          Level
          <input
            type="number"
            min={1}
            max={100}
            value={level}
            onChange={(e) => setLevel(Math.min(100, Math.max(1, Number(e.target.value) || 1)))}
          />
        </label>
      </div>
      <output>{result}</output>
    </main>
  );
}

function Pick(props: {
  label: string;
  value: string;
  options: string[];
  onChange: (v: string) => void;
}) {
  return (
    <label>
      {props.label}
      <select value={props.value} onChange={(e) => props.onChange(e.target.value)}>
        {props.options.map((o) => (
          <option key={o}>{o}</option>
        ))}
      </select>
    </label>
  );
}
