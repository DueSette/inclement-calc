// The "How it works" panel behind the ⓘ button: what the controls do and how Inclement's AI decides.
// Everything here describes the code ported from Inclement's source (src/ai, src/engine).

import { useEffect, useState, type ReactNode } from "react";

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="info-section">
      <h3>{title}</h3>
      {children}
    </section>
  );
}

export function InfoButton() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);
  return (
    <>
      <button className="info-btn" onClick={() => setOpen(true)} title="How it works" aria-label="How it works">i</button>
      {open && (
        <div className="info-backdrop" onClick={() => setOpen(false)}>
          <div className="info-modal" role="dialog" aria-label="How it works" onClick={(e) => e.stopPropagation()}>
            <div className="info-head">
              <h2>How it works</h2>
              <button className="icon" onClick={() => setOpen(false)} aria-label="Close">×</button>
            </div>
            <InfoContent />
          </div>
        </div>
      )}
    </>
  );
}

function InfoContent() {
  return (
    <div className="info-body">
      <Section title="The calc">
        <ul>
          <li><b>Moves at the top</b>: each move's damage as % of the target's HP. Click one for the full result: the damage
            range, every possible roll, and how many hits it takes to KO, counting entry hazards and end-of-turn damage
            (weather, status, Leftovers...).</li>
          <li><b>crit x%</b> next to a move: the chance it crits. Click it to count that move as a critical hit everywhere.
            The base chance is 1 in 24 (4.2%), then 12.5%, 50% and 100% with more crit stages.</li>
          <li><b>Moves first / second</b>: compares Speed in battle, with abilities (Swift Swim, Chlorophyll...), boosts,
            items, Tailwind, paralysis and Trick Room. It only applies to moves of the same priority. The Speed row shows
            the stat and, when something changes it, the Speed in battle (e.g. 119 → 297).</li>
          <li><b>HP</b>: type the HP value or the percentage. <b>Item / Ability On-Off</b>: Off keeps it selected but ignores
            it (a used berry, Knock Off, Gastro Acid). <b>Mega Evolve</b>: switches form in place, keeping the build.</li>
          <li><b>EVs on / off</b>: on, trainer Pokémon get the EVs of their preset spread and yours count. Inclement leaves EVs
            out on Normal difficulty, so picking Normal turns this off for both sides (your EVs stay saved, just greyed
            out and not counted); you can flip it. <b>Level cap</b>: most trainers' levels
            follow it, and it follows the highest level in your planning area by itself (you can type it too). Changing it updates the
            loaded trainer's Pokémon. <b>Level up to Lv…</b> next to your Pokémon's level sets it to the cap. <b>+ / −</b>
            next to a stat change its stage one step</li>
          <li><b>Draining moves</b> (Drain Punch, Giga Drain...) show "heals x%" of the user's max HP next to their damage
            (Big Root: ×1.5 in Inclement; Liquid Ooze: "loses"). <b>Leech Seeded / Ingrain / Aqua Ring</b> count in
            end-of-turn HP; a seeded Pokémon's 1/8 heals the Pokémon facing it.</li>
          <li><b>Swapping places</b> (doubles): drag one of the two Pokémon at the top of a panel onto the other to swap
            slots A and B. The AI judges switches against the Pokémon across from each slot, so positions matter.</li>
          <li><b>Debug string</b>: the faint <code>{"{}"}</code> button next to this one copies the whole board (both sides,
            field, trainer, planning area and the AI's exact input) as one string to send with a bug report.</li>
          <li><b>Trainer search</b>: type a name, class or id, or a Pokémon (e.g. "aggron") to find the trainers who use
            it. Name matches come first; trainers found by Pokémon show which of their Pokémon matched. Works in the
            Partner trainer search too.</li>
          <li><b>Inverse battle</b> (Field panel): the game's inverse type chart, so super effective and not very
            effective swap and immunities become weaknesses. It covers damage, Stealth Rock and the AI. As in Inclement,
            Flying types and Levitate still dodge Ground moves, since that check isn't part of the chart. It turns on by
            itself for Tate &amp; Liza's first fight and off when you load another trainer.</li>
          <li><b>Two-trainer battles</b> (Edwardo and Flint at Fortree's gym): turn on Doubles, load the first trainer,
            then search the second under <b>Partner trainer</b>. Each brings up to 3 Pokémon and has its own tray and slot
            (A and B); each AI only switches to or sends in its own trainer's Pokémon, and uses both trainers' AI flags
            together, as the game does.</li>
          <li><b>Encored</b>: pick the move it's locked into. Its other moves are struck through, the AI only picks
            that move (or switches: see below), and it won't try Encore on a Pokémon that's already Encored.</li>
          <li><b>Opponent's team</b> (bottom of its panel): click a Pokémon to send it out; <b>KO</b> or right-click
            marks it fainted, so the AI won't switch to it or send it in. Click the opponent's sprite at the top when it
            faints to pick who replaced it. In the AI panel you can also click a "Switch to..." row or the "next in"
            Pokémon. A Pokémon that switches out keeps its HP and status for when it comes back.</li>
          <li><b>Saved Pokémon</b>: drag Pokémon (or double-click them) from <b>All Pokémon</b> into <b>Planning</b>,
            wherever they are in the game. The planning area is what the AI sees as your party (the first 6) and sets the
            level cap. Drag one out, or click its ×, to take it out; drop one on the <b>Graveyard</b> to mark it dead.
            Click any of them to put it on the field; edits save back. Fill it by reading your save file, a Showdown
            export or a NuzDiary link. <b>Best defenders</b> sorts All Pokémon by the most damage the enemy on display would
            do to each one (badge: % of its HP), rated at the level cap and evolved as it would be by then (level
            evolutions up to the cap; stones, friendship and trades assumed; branching lines like Eevee stay as they are).</li>
        </ul>
      </Section>

      <Section title="What the AI knows">
        <ul>
          <li><b>Its first turn out</b>: some moves score differently on the turn a Pokémon comes in (setup moves,
            Fake Out...). Untick it for later turns.</li>
          <li><b>Ability seen / Item seen / Moves seen</b>: the AI only knows what you've revealed. Unrevealed abilities are
            guessed; it predicts your damage from the moves it has seen. Trainers with the <i>check foe</i> flag know your
            ability and moves anyway.</li>
          <li><b>Last move that hit it</b>: matters for switching (below).</li>
          <li><b>AI flags</b> (under the AI panel) say which scoring steps this trainer uses.</li>
        </ul>
      </Section>

      <Section title="How the AI picks a move">
        <ol>
          <li>Every move starts at <b>100</b>.</li>
          <li>Each AI flag the trainer has runs one pass that adds or takes points:
            <ul>
              <li><b>check bad move</b>: big penalties for moves that do nothing (immune target, status on an
                already-statused foe, a weather that's already up, healing at full HP...).</li>
              <li><b>try to faint</b>: a move that KOs gets <b>+4</b> if the AI moves first (or it has priority), <b>+2</b> if
                not. Otherwise: +2 for high-crit moves, +4 / +2 for 4× / 2× effective, −1 for weak hits, +1 for the
                strongest. When it is slower and you can KO it, its best damage gets +1 and the rest −1.</li>
              <li><b>check viability</b>: move-by-move judgement (setup when safe, recovery when low, paralysing a faster
                foe, pivoting...). One known oddity: Volt Switch / U-turn get <b>−10</b> when the AI is faster and they
                would KO, so it often picks something else.</li>
              <li>Others (setup first turn, risky, prefer strongest, Baton Pass, doubles, HP aware) when the trainer has them.</li>
            </ul>
          </li>
          <li>The highest score wins; ties are picked at random. Many steps roll random numbers, so the panel shows the
            exact odds (or an estimate from thousands of simulated turns when there are too many combinations).</li>
          <li><b>Move scores</b> shows each move's final score with its odds.</li>
        </ol>
      </Section>

      <Section title="When the AI switches out">
        <p>Before picking a move, the AI checks whether to switch. It never switches if it's trapped (Mean Look, Arena
          Trap, Shadow Tag, Magnet Pull, wrap moves, Ingrain) or has no one left. Otherwise, in this order:</p>
        <ol>
          <li><b>All moves bad</b>: no move scored above 95 (93 without check viability), it has at least half its HP and
            a base stat total of 310 or more, and there's a Pokémon to bring in.</li>
          <li><b>Perish Song</b> about to end.</li>
          <li><b>Absorb your move</b>: the last move that hit it was Fire / Water / Electric / Grass and a party member's
            ability absorbs it (Flash Fire, Water Absorb, Volt Absorb, Sap Sipper...): 50% per such Pokémon, and less
            likely if it already has a super-effective move.</li>
          <li>From here on it stays in if switching back in would kill it to hazards or it's below 1/8 HP.</li>
          <li><b>Encored</b>, <b>against Wonder Guard</b> with no super-effective move, or <b>asleep with Natural Cure</b>.</li>
          <li>It <b>stays in</b> if it has a super-effective move (90% per move) or more than +3 in total stat boosts.</li>
          <li><b>Attacking stat at −2 or lower</b> (its main one, Attack or Sp. Atk): switches.</li>
          <li><b>Bad matchup</b>: a party member is immune (50%) or resists (33%) the last move that hit it, and has a
            super-effective move on you.</li>
        </ol>
      </Section>

      <Section title="Who comes in">
        <p>The same choice is used for a switch and after a faint ("If ... faints, next in" in the AI panel). Some
          switches above already name the Pokémon (the absorber, the one with the good matchup). Otherwise, in order:</p>
        <ol>
          <li><b>Baton Pass</b> user, at random, if it has 2 Pokémon left (or 1 time in 3 with more).</li>
          <li><b>Defensive pick</b>: a Pokémon suited to the type of the move it expects from you, with a super-effective
            move. (A quirk in Inclement's code makes this only work for single-typed Pokémon.)</li>
          <li><b>Offensive pick</b>: the one whose types hit you hardest, with a super-effective move (same quirk).</li>
          <li><b>Most damage</b>: the Pokémon with the single strongest move against you.</li>
          <li>Otherwise the first one left in party order.</li>
        </ol>
        <p className="muted">Fainted Pokémon (KO) and the one already out in doubles are never picked.</p>
      </Section>

      <Section title="Where this comes from">
        <p className="muted">Damage, Speed and the AI are ported from Inclement Emerald's source (v1.13), oddities included,
          so the calc does what the game does, not what it should do. No Inclement trainer carries bag items, so the AI
          never uses Potions or X items.</p>
      </Section>
    </div>
  );
}
