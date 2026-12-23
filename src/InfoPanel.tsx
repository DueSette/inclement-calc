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
            out and not counted); you can flip it, and it stays as you set it when a NuzDiary link or save brings the same
            difficulty again. <b>Level cap</b>: most trainers' levels
            follow it, and it follows the highest level in your planning area by itself (you can type it too). Changing it updates the
            loaded trainer's Pokémon. <b>Level up to Lv…</b> next to your Pokémon's level sets it to the cap. <b>+ / −</b>
            next to a stat change its stage one step</li>
          <li><b>Draining moves</b> (Drain Punch, Giga Drain...) show "heals x%" of the user's max HP next to their damage
            (Big Root: ×1.5 in Inclement; Liquid Ooze: "loses"). <b>Leech Seeded / Ingrain / Aqua Ring</b> count in
            end-of-turn HP; a seeded Pokémon's 1/8 heals the Pokémon facing it.</li>
          <li><b>Recoil, Life Orb, Shell Bell</b> show next to each move's damage as a share of the user's max HP. Recoil is
            a share of the HP actually taken off; Rock Head stops it, but Magic Guard doesn't in Inclement. Inclement's
            <b>Shell Bell</b> heals a third of the HP the holder is missing (after recoil), so it shows nothing at full HP.
            Sheer Force turns off Life Orb and Shell Bell on the moves it boosts.</li>
          <li><b>Multi-hit moves</b> show their damage for all the hits. Pin Missile, Icicle Spear and the other 2–5 hit
            moves get a <b>×2–5</b> picker: left at ×2–5 it uses the game's odds (2 hits 1/6, 3 hits 1/3, 4 and 5 hits
            1/4 each), so the range runs from 2 low rolls to 5 high rolls; pick ×2…×5 to count that many hits. Skill
            Link always hits 5 times. Moves that always hit twice (Double Kick, Dual Wingbeat...) show ×2.
            <b>Triple Kick / Triple Axel</b> get ×1–×3 (default ×3): in Inclement their hits have power 40, 60 and 80,
            and each hit after the first checks accuracy again (90%), ending the move on a miss, unless the user has
            Skill Link.</li>
          <li><b>Side effects</b> show as small chips after the damage: <b>BRN / PAR / FRZ / PSN / TOX / SLP / CNF</b>,
            <b>flinch</b>, and stat changes (<b>▼</b> red, <b>▲</b> green; outlined when they change the user's own stats).
            The small number is the % chance; no number means it always happens. Serene Grace doubles the chance and
            Pyromancy makes burns ×5. Sheer Force hides the effects on the target (in Inclement it keeps the ones on the
            user), and the target's Shield Dust hides status and flinch, but not stat drops.</li>
          <li><b>Swapping places</b> (doubles): drag one of the two Pokémon at the top of a panel onto the other to swap
            slots A and B. The AI judges switches against the Pokémon across from each slot, so positions matter.</li>
          <li><b>Debug string</b>: the faint <code>{"{}"}</code> button next to this one copies the whole board (both sides,
            field, trainer, planning area and the AI's exact input) as one string to send with a bug report.</li>
          <li><b>Trainer search</b>: type a name, class or id, or a Pokémon (e.g. "aggron") to find the trainers who use
            it. Name matches come first; trainers found by Pokémon show which of their Pokémon matched. Works in the
            Partner trainer search too.</li>
          <li><b>Trainers by area</b>: type an area ("magma hideout", "route 110", "rustboro gym") to list its
            trainers in the order you walk into them, worked out from the game's maps: distance from the side you
            enter from, with the gym leader last. A trainer in an area gets <b>‹ ›</b> arrows to load the one before or
            after it on the way. There are none past the area's first and last trainer, or for trainers met elsewhere
            (rematches, the Battle Frontier). Your rival has a version for each starter, May or Brendan: the arrows land on
            yours, and area lists show it first. Your starter comes from your box (when it holds one starter line), May
            or Brendan from the last rival you picked in the search or that NuzDiary sent.</li>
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
          <li><b>2 foes / all 3 / random</b> on a move (doubles only): it hits both foes (Rock Slide, Dazzling Gleam), both foes
            and your partner (Earthquake, Surf), or a random foe each turn (Outrage, Thrash, Petal Dance, Uproar). Damage
            for moves that hit more than one is shown with the ×0.75 the game applies.</li>
          <li><b>⊘ next to a move</b>: marks it disabled (Disable, Cursed Body). It's struck through and the AI won't
            pick it (or, on your side, knows you can't use it). One move at a time, as in the game: marking another moves it.</li>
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
          <li><b>Last move it used</b>: the last move your Pokémon used. The AI guesses you'll use it again, and if it
            landed on the AI's Pokémon it matters for switching (below). In doubles, also pick which of the AI's two it
            hit (by default the one across), or "neither" if it missed, was blocked or aimed elsewhere.</li>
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
          <li><b>Absorb your move</b>: the last move of yours that landed on it was Fire / Water / Electric / Grass and a party member's
            ability absorbs it (Flash Fire, Water Absorb, Volt Absorb, Sap Sipper...): 50% per such Pokémon, and less
            likely if it already has a super-effective move.</li>
          <li>From here on it stays in if switching back in would kill it to hazards or it's below 1/8 HP.</li>
          <li><b>Encored</b>, <b>against Wonder Guard</b> with no super-effective move, or <b>asleep with Natural Cure</b>.</li>
          <li>It <b>stays in</b> if it has a super-effective move (90% per move) or more than +3 in total stat boosts.</li>
          <li><b>Attacking stat at −2 or lower</b> (its main one, Attack or Sp. Atk): switches.</li>
          <li><b>Bad matchup</b>: a party member is immune (50%) or resists (33%) the last move of yours that landed on it, and has a
            super-effective move on you.</li>
        </ol>
      </Section>

      <Section title="Who comes in">
        <p>The AI picks a Pokémon to bring in the same way whether it is switching out or replacing one that fainted
          (that's the "If ... faints, next in" line in the AI panel). It does not look at how much HP anyone has left,
          and it does not plan ahead: it compares its options against <b>one</b> of your Pokémon, as things stand right
          now.</p>

        <h4>Which of your Pokémon it compares against</h4>
        <ul>
          <li><b>Singles</b>: the Pokémon you have out.</li>
          <li><b>Doubles</b>: the one directly across from the empty slot. Its slot A faces your slot A, its slot B faces
            your slot B. If that slot is empty, it uses your other Pokémon. So the same trainer can bring in different
            Pokémon depending on which of its slots emptied, and swapping your two Pokémon around can change its answer.</li>
        </ul>

        <h4>Who can't be picked</h4>
        <p>Fainted Pokémon, the ones already on the field, and one its partner slot has already chosen this turn. In a
          two-trainer battle, each trainer only picks from its own Pokémon.</p>

        <h4>When it's switching out for a reason that names someone</h4>
        <p>Two of the reasons to switch out (see above) already come with a Pokémon:</p>
        <ul>
          <li><b>To absorb your move</b>: it goes through its party in order and, for each Pokémon whose ability absorbs
            the move that just hit it (Flash Fire, Water Absorb, Volt Absorb...), flips a coin. The first one that wins
            the flip comes in.</li>
          <li><b>Bad matchup</b>: it goes through its party in order and looks for a Pokémon that is immune to (or resists)
            the move that just hit it and has a super-effective move against the Pokémon that used it. Each such move
            gets a roll (1 in 2 if immune, 1 in 3 if it resists); the first success comes in.</li>
        </ul>

        <h4>Otherwise: four checks in order, the first that finds someone wins</h4>
        <ol>
          <li><b>Baton Pass.</b> If it has a Pokémon that knows Baton Pass, it brings in one of those at random: always when
            it has exactly 2 Pokémon to choose from, 1 time in 3 when it has more.</li>
          <li><b>Defensive check.</b> It guesses the type of your next attack: one of your Pokémon's own types, or a
            damaging move it has already seen you use if that would hit harder. Then it looks for a Pokémon suited to that
            type, which also needs a super-effective move against you. Two bugs in Inclement's code make this check odd:
            <ul>
              <li>Pokémon with <b>two types are never chosen</b> here (the arithmetic overflows to zero), so only
                single-typed Pokémon count.</li>
              <li>Among those, it prefers the one that takes the <b>most</b> damage from your guessed type (the comparison
                is backwards), and it gives up on this check if that Pokémon is the first single-typed one in its party.</li>
            </ul>
            In practice this check rarely fires.</li>
          <li><b>Offensive check.</b> It ranks its Pokémon by how well their <i>own types</i> hit your Pokémon's types and
            takes the best-ranked one that has a super-effective move against you. The same overflow bug means this only
            works when both the candidate and your Pokémon have a single type; otherwise it finds nobody.</li>
          <li><b>Strongest single hit.</b> For every damaging move of every candidate it estimates the damage to your
            Pokémon, using the candidate's own stats, ability and item and the current weather and field. The Pokémon with
            the single most damaging move comes in; on a tie, the one earlier in the party. Most real choices are decided
            here.</li>
        </ol>
        <p>If even that finds nobody (for example, no one has a damaging move), it takes the first Pokémon left in party
          order.</p>

        <h4>Small print</h4>
        <ul>
          <li>"Super-effective move" is judged by the move's type only, and as if the Pokémon <i>leaving</i> were using
            it. That only matters when the one leaving has an ability that changes move types (Pixilate, Normalize...) or
            Scrappy.</li>
          <li>In the defensive check, your attack's type is judged against the first type of the Pokémon leaving, not the
            one coming in.</li>
        </ul>

        <h4>Example</h4>
        <p>Winona (doubles) has Emolga and Altaria left; you have Zapdos and Dragonite out. Neither of hers is single-typed
          and neither has a super-effective move on yours, so checks 2 and 3 find nobody and the strongest hit decides.
          Against Zapdos, Emolga's Hurricane is resisted and Earthquake can't hit, so Altaria's Return wins: the slot across
          from Zapdos brings in Altaria. Against Dragonite, Emolga's Hurricane beats Altaria's Return: the slot across from
          Dragonite brings in Emolga.</p>
      </Section>

      <Section title="Where this comes from">
        <p className="muted">Damage, Speed and the AI are ported from Inclement Emerald's source (v1.13), oddities included,
          so the calc does what the game does, not what it should do. No Inclement trainer carries bag items, so the AI
          never uses Potions or X items.</p>
      </Section>
    </div>
  );
}
