// A damaging move's side effects, for the small icons next to its damage: status, confusion, flinch and stat changes.
// Mapped from Inclement's battle scripts (data/battle_scripts_1.s: which MOVE_EFFECT_* each EFFECT_* sets) and
// Cmd_seteffectwithchance / SetMoveEffect (src/battle_script_commands.c). Effects specific to one move are left out.

import { moves } from "./data/inclement.ts";
import type { Battler } from "./engine/battle.ts";

export type FxKind = "brn" | "par" | "frz" | "psn" | "tox" | "slp" | "cnf" | "flinch" | "tri" | "stat";

export interface MoveFx {
  kind: FxKind;
  /** Short text on the icon: BRN, flinch, Def▼... */
  label: string;
  /** % chance after Serene Grace / Pyromancy, or null when it always happens. */
  chance: number | null;
  /** Changes the user's stats rather than the target's. */
  self: boolean;
  title: string;
}

type Base = { kind: FxKind; label: string; self?: boolean; certain?: boolean; what: string };

const STATUS: Record<string, Base> = {
  brn: { kind: "brn", label: "BRN", what: "burn the target" },
  par: { kind: "par", label: "PAR", what: "paralyse the target" },
  frz: { kind: "frz", label: "FRZ", what: "freeze the target" },
  psn: { kind: "psn", label: "PSN", what: "poison the target" },
  tox: { kind: "tox", label: "TOX", what: "badly poison the target" },
  slp: { kind: "slp", label: "SLP", what: "put the target to sleep" },
  cnf: { kind: "cnf", label: "CNF", what: "confuse the target" },
  flinch: { kind: "flinch", label: "flinch", what: "make the target flinch (only if it hasn't moved yet this turn)" },
};
const stat = (label: string, what: string, self = false, certain = false): Base => ({ kind: "stat", label, self, certain, what });

/** By move effect (EFFECT_*). */
const BY_EFFECT: Record<string, Base[]> = {
  EFFECT_BURN_HIT: [STATUS.brn], EFFECT_SCALD: [STATUS.brn],
  EFFECT_PARALYZE_HIT: [STATUS.par], EFFECT_THUNDER: [STATUS.par],
  EFFECT_FREEZE_HIT: [STATUS.frz], EFFECT_FREEZE_DRY: [STATUS.frz],
  EFFECT_POISON_HIT: [STATUS.psn], EFFECT_SHELL_SIDE_ARM: [STATUS.psn],
  EFFECT_POISON_FANG: [STATUS.tox],
  EFFECT_CONFUSE_HIT: [STATUS.cnf], EFFECT_HURRICANE: [STATUS.cnf],
  EFFECT_FLINCH_HIT: [STATUS.flinch], EFFECT_TWISTER: [STATUS.flinch], EFFECT_SNORE: [STATUS.flinch],
  EFFECT_FAKE_OUT: [{ ...STATUS.flinch, what: "make the target flinch (it only works on the user's first turn out)" }],
  EFFECT_TRI_ATTACK: [{ kind: "tri", label: "BRN/PAR/FRZ", what: "burn, paralyse or freeze the target (one of the three at random)" }],
  EFFECT_ATTACK_DOWN_HIT: [stat("Atk▼", "lower the target's Attack by 1")],
  EFFECT_DEFENSE_DOWN_HIT: [stat("Def▼", "lower the target's Defense by 1")],
  EFFECT_GRAV_APPLE: [stat("Def▼", "lower the target's Defense by 1")],
  EFFECT_SPEED_DOWN_HIT: [stat("Spe▼", "lower the target's Speed by 1")],
  EFFECT_BULLDOZE: [stat("Spe▼", "lower the target's Speed by 1")],
  EFFECT_SPECIAL_ATTACK_DOWN_HIT: [stat("SpA▼", "lower the target's Sp. Atk by 1")],
  EFFECT_SPECIAL_DEFENSE_DOWN_HIT: [stat("SpD▼", "lower the target's Sp. Def by 1")],
  EFFECT_SPECIAL_DEFENSE_DOWN_HIT_2: [stat("SpD▼▼", "lower the target's Sp. Def by 2")],
  EFFECT_ACCURACY_DOWN_HIT: [stat("Acc▼", "lower the target's accuracy by 1")],
  EFFECT_ATTACK_UP_HIT: [stat("Atk▲", "raise the user's Attack by 1", true)],
  EFFECT_DEFENSE_UP_HIT: [stat("Def▲", "raise the user's Defense by 1", true)],
  EFFECT_DEFENSE_UP2_HIT: [stat("Def▲▲", "raise the user's Defense by 2", true)],
  EFFECT_SP_ATTACK_UP_HIT: [stat("SpA▲", "raise the user's Sp. Atk by 1", true)],
  EFFECT_SPEED_UP_HIT: [stat("Spe▲", "raise the user's Speed by 1", true)],
  EFFECT_AURA_WHEEL: [stat("Spe▲", "raise the user's Speed by 1 (Morpeko only)", true)],
  EFFECT_ALL_STATS_UP_HIT: [stat("all▲", "raise all the user's stats by 1", true)],
  EFFECT_RAPID_SPIN: [stat("Spe▲", "raise the user's Speed by 1 (and clear hazards and binding from its side)", true, true)],
  // Drops on the user that always happen (MOVE_EFFECT_CERTAIN).
  EFFECT_CLOSE_COMBAT: [stat("Def▼ SpD▼", "lower the user's Defense and Sp. Def by 1", true, true)],
  EFFECT_SUPERPOWER: [stat("Atk▼ Def▼", "lower the user's Attack and Defense by 1", true, true)],
  EFFECT_OVERHEAT: [stat("SpA▼▼", "lower the user's Sp. Atk by 2", true, true)],
  EFFECT_HAMMER_ARM: [stat("Spe▼", "lower the user's Speed by 1", true, true)],
  EFFECT_ATTACKER_DEFENSE_DOWN_HIT: [stat("Def▼", "lower the user's Defense by 1", true, true)],
  EFFECT_V_CREATE: [stat("Def▼ SpD▼ Spe▼", "lower the user's Defense, Sp. Def and Speed by 1", true, true)],
};

/** Moves whose status comes from the move's argument: MOVE_EFFECT_* for two-turn moves and Bounce, STATUS1_* otherwise. */
const BY_MOVE_EFFECT_ARG: Record<number, Base> = { 3: STATUS.brn, 4: STATUS.frz, 5: STATUS.par, 8: STATUS.flinch };
const BY_STATUS1_ARG: Record<number, Base> = { 7: STATUS.slp, 8: STATUS.psn, 16: STATUS.brn, 32: STATUS.frz, 64: STATUS.par, 128: STATUS.tox };

const MOLD_BREAKERS = new Set(["ABILITY_MOLD_BREAKER", "ABILITY_TERAVOLT", "ABILITY_TURBOBLAZE"]);

function baseEffects(move: string): Base[] {
  const m = moves[move];
  const arg = typeof m.argument === "number" ? m.argument : 0;
  switch (m.effect) {
    case "EFFECT_TWO_TURNS_ATTACK": // Sky Attack, Freeze Shock, Ice Burn
    case "EFFECT_SEMI_INVULNERABLE": // Bounce
      return BY_MOVE_EFFECT_ARG[arg] ? [BY_MOVE_EFFECT_ARG[arg]] : [];
    case "EFFECT_RECOIL_33_STATUS": // Flare Blitz, Volt Tackle
    case "EFFECT_RELIC_SONG":
      return BY_STATUS1_ARG[arg] ? [BY_STATUS1_ARG[arg]] : [];
    case "EFFECT_FLINCH_STATUS": // Fire / Ice / Thunder Fang: two separate rolls
      return [STATUS.flinch, ...(BY_STATUS1_ARG[arg] ? [BY_STATUS1_ARG[arg]] : [])];
    default:
      return BY_EFFECT[m.effect] ?? [];
  }
}

/**
 * The side effects shown for `move` from `attacker` against `defender`.
 * Sheer Force (on a move it boosts) cancels the effects on the target but, in Inclement, not the ones on the user
 * (SetMoveEffect only checks it when the effect doesn't affect the user). Shield Dust blocks status, confusion and
 * flinch from a secondary effect (MOVE_EFFECT_* up to 9), not stat drops. Serene Grace doubles the chance;
 * Pyromancy (Inclement) makes a Fire move's burn chance ×5.
 */
export function moveEffects(move: string, attacker: Battler, defender: Battler | null): MoveFx[] {
  const m = moves[move];
  if (!m || m.power <= 0) return [];
  const abil = attacker.gastroAcid ? "ABILITY_NONE" : attacker.ability;
  const sheerForce = abil === "ABILITY_SHEER_FORCE" && m.flags.includes("FLAG_SHEER_FORCE_BOOST");
  const defAbil = !defender || defender.gastroAcid || MOLD_BREAKERS.has(abil) ? "" : defender.ability;
  const out: MoveFx[] = [];
  for (const b of baseEffects(move)) {
    if (!b.self && sheerForce) continue;
    if (!b.self && b.kind !== "stat" && defAbil === "ABILITY_SHIELD_DUST") continue;
    let chance: number | null = null;
    let note = "";
    if (!b.certain) {
      chance = m.secondaryEffectChance ?? 0;
      if (abil === "ABILITY_SERENE_GRACE") { chance *= 2; note = " (Serene Grace doubles it)"; }
      else if (abil === "ABILITY_PYROMANCY" && m.type === "Fire" && m.effect === "EFFECT_BURN_HIT") { chance *= 5; note = " (Pyromancy: ×5)"; }
      if (chance <= 0) continue;
      if (chance >= 100) chance = null;
    }
    const title = chance === null
      ? `Always: ${b.what}${note}`
      : `${chance}% chance to ${b.what}${note}`;
    out.push({ kind: b.kind, label: b.label, chance, self: !!b.self, title });
  }
  return out;
}
