// Small shared UI pieces.

import { species } from "./data/inclement.ts";

export const speciesLabel = (k: string) => {
  const s = species[k];
  return s ? (s.form ? `${s.name}-${s.form}` : s.name) : k;
};

export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Number.isFinite(v) ? Math.round(v) : lo));

export function Segmented(props: { value: string; options: { value: string; label: string }[]; onChange: (v: string) => void }) {
  return (
    <div className="segmented">
      {props.options.map((o) => (
        <button key={o.value} className={`seg ${props.value === o.value ? "on" : ""}`} onClick={() => props.onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Toggle(props: { label: string; value: boolean; onChange: (v: boolean) => void }) {
  return (
    <button className={`seg ${props.value ? "on" : ""}`} onClick={() => props.onChange(!props.value)}>
      {props.label}
    </button>
  );
}
