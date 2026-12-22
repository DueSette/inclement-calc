# inclement-calc

A damage calculator for the ROM hack **Inclement Emerald** (v1.13), as a static site.
Damage numbers come from our own port of Inclement's damage formula (`src/engine/`), because the game's formula differs from the official games and from Smogon's calc (see below).
The AI predictions are our own code too: how likely the AI is to switch out, which Pokémon it sends in, and how likely it is to pick each move.
They follow the rules in Inclement's source ([BuffelSaft/pokeemerald](https://github.com/BuffelSaft/pokeemerald)).
That repo has no licence, so we read it for the rules and copy none of its code.

## Run

```bash
npm install
npm run dev      # local dev server
npm run build    # type-check + production build into dist/
npm test         # engine tests (Node's own test runner)
```

Production builds use the base path `/inclement-calc/` for GitHub Pages.

## Damage engine

`src/engine/damage.ts` ports `CalculateMoveDamage` and the functions it calls from `battle_util.c`, and the move-type rules from `battle_main.c`.
Things that differ from the official games, all reproduced:
- The random roll (85–100%) is applied last, after every other modifier.
- STAB, type effectiveness, screens, damage-reducing abilities, Life Orb, Expert Belt and resist berries are chained into one modifier and applied once.
- Rain and sun from an ability (Drizzle, Drought) boost moves by 1.2×; from a move (Rain Dance, Sunny Day), 1.5×. Ability weather is permanent.
- Blaze, Torrent, Overgrow, Swarm (and the custom Vengeance for Ghost) give 1.2× always, 1.5× at a third of HP or less.
- Hail gives Ice types 1.5× Defense.
- Source bugs: Ice Scales halves special damage twice; Liquid Voice also gives physical moves 1.5× (missing `break`);
  Power Fists' "punches hit Special Defense" is never reached, so it acts as Iron Fist.
- More source bugs: multi-hit moves hit 2/3/4/5 times 1/6, 1/3, 1/4, 1/4 of the time (the code's comment says 1/3, 1/3, 1/6, 1/6);
  Fling's power is never set (a "todo"), so it hits with power 1; Plus and Minus also boost physical moves.
- Custom abilities: Keen Edge, Power Fists, Whiteout, Vengeance, Prism Scales, Sand Song, Chloroplast (Solar Beam only, in the damage code).

## Your Pokémon

The "Saved Pokémon" box at the bottom of your panel keeps your Pokémon in the browser (localStorage, nothing is
uploaded) as sprites, in three areas: **Planning** (the Pokémon you're considering for the fight, dragged or
double-clicked in from anywhere), **All Pokémon** (everyone alive, wherever they are in the game) and the
**Graveyard** (drop one there to mark it dead). The planning area is what the AI sees as your party (the first 6).
Click any of them to put it on the field; changes to its level, moves, item and so on save back. Re-reading a save
keeps your planning area (it starts from the save's party only when the area is empty). "Export planning" /
"Export all" give Showdown text back. Code: `src/sets.ts`
(import/export) and `src/BoxPanel.tsx`. Sprites are loaded at runtime from Pokémon Showdown's sprite server
(`src/sprites.ts`); none are kept in this repo.

"Read save file…" reads an Inclement save (.sav) directly in the browser: party, PC boxes (pick the boxes you use as a
graveyard, and those Pokémon count as dead), with held items, natures, ability slots, EVs and IVs, and sets the
trainer loader's difficulty and your highest level from it. The file never leaves your computer. Code:
`src/saveFile.ts`, adapted from NuzDiary's Gen 3 reader.

NuzDiary can open the calc with a run's Pokémon: `#nuzdiary=<base64url JSON>` in the URL, carrying the save's own
species, move and item numbers, which the calc decodes with Inclement's tables. The format is described at the top
of `src/handoff.ts`. The calc asks before adding new Pokémon, and matches them by personality value, so a later import
updates silently instead of duplicating. The link can also name the opposing trainer (matched against Inclement's
trainers by name, team and location), your level and the difficulty, to open the calc straight on a fight with your
first living party members on the field.

## Data

`data-source/generated/inclement/*.json` is generated from Inclement's source (pinned to commit `93e9673`, v1.13):

```bash
npm run data:download   # the source files the build reads, plus every map's events, scripts and block grid (~16 MB in all), into data-source/inclement/ (git-ignored)
npm run data:build      # parse them into data-source/generated/inclement/
```

`scripts/lib/walk-order.mjs` turns the maps into `areas.json`: each area's trainers in the order you walk into them.
It finds each trainer's spot from the event whose script starts the battle, then walks the passable tiles from the area's entrance.

`scripts/lib/cparse.mjs` is a small reader for the C tables (preprocessor conditionals and designated initializers).
The source builds two variants behind `REBALANCED_VERSION`, which is on in the released source.
`npm run data:build` builds that one; `node scripts/build-data.mjs --vanilla` writes the other to `data-source/generated/inclement-vanilla/`.
`src/data/inclement.ts` holds the types.

Rules taken from the source:
- Trainer search matches names, classes, ids and the Pokémon in each team ("aggron" lists every trainer with one).
- Inverse battles: the "Inverse battle" switch uses the game's `sInverseTypeEffectivenessTable` for damage,
  Stealth Rock and the AI. Ground still misses Flying types and Levitate (that check is outside the chart). It turns
  on for `TRAINER_TATE_AND_LIZA_1`, whose party the source marks "Inverse Battle!".
- Two-trainer battles (two trainers fighting together, each sending one Pokémon): load the first trainer in
  doubles and add the second as "Partner trainer". As in the game, each brings at most 3 Pokémon (party slots 0-2
  and 3-5), each AI only switches within its own three, and the AI flags are both trainers' together.
- Every trainer team is "held item + custom moves": each level is an offset from the highest level in your party, clamped to 1–100.
- IVs, nature and EVs come from a preset spread. The "EVs" switch applies the EVs to every trainer Pokémon
  and counts yours; off leaves EVs out on both sides. Picking a difficulty sets it the way the game does (off on Normal, on for Hard and Challenge), and you can flip it.
  Changing it, the difficulty or your level updates the trainer Pokémon already loaded. Settings are remembered.
- Ability slot 0, 1 or 2 (hidden); an empty slot falls back to slot 0.

## AI

`src/ai/` follows the game's own structure, file by file, under the C function names, so it can be checked against
the source (conventions in `src/ai/PORTING.md`). Every random roll the AI makes (`Random() % n`, ability guesses,
tie-breaks) goes through `G.rng`, which counts each outcome with its exact probability. Game bugs that change the
AI's choices are kept and marked `// Quirk:` (e.g. scores are signed bytes and wrap past 127; the "+1" score bonuses
for stat-up and poison moves do nothing; the defensive switch-in pick almost never fires). Gaps are marked
`// TODO(port):` or `// Not modelled:`.

## Status

1. ✅ Skeleton: Vite + React + TypeScript.
2. ✅ Inclement's data from its source: species (incl. forms), moves, abilities, items, learnsets, trainer teams + AI flags, type chart.
   ✅ Damage engine ported from the source (`src/engine/damage.ts`); Smogon's calc removed.
   ✅ Fixed-damage, one-hit KO and counter moves, crit chance, multi-hit counts, Photon Geyser / Shell Side Arm,
   Natural Gift, Fling, Beat Up, doubles partner abilities, Neutralizing Gas, and Sturdy / Focus Sash / Disguise in the KO text.
3. ✅ AI (`src/ai/`): Inclement's battle AI ported from `battle_ai_main.c`, `battle_ai_util.c` and
   `battle_ai_switch_items.c`. The page shows, for a trainer's Pokémon against yours (singles or doubles, with targets), the odds of each
   move, of switching (and to which Pokémon), and every move's final score. Odds are exact when the AI's random
   rolls have few enough combinations, otherwise estimated from simulated turns (the page says which).
   Trainer item use is ported too, but no Inclement trainer carries bag items, so it never happens in the game.
   Not yet: the game's turn history beyond "first turn" and
   "your last move".
4. Check against the game in an emulator.
5. Host on GitHub Pages.

The background and the map of Inclement's AI source are in `INCLEMENT-CALC-HANDOVER.md` in the NuzDiary repo.

## Credits and licence

Our code is MIT ([LICENSE](LICENSE)). Inclement Emerald is by BuffelSaft, built on pret/pokeemerald and the RHH
pokeemerald-expansion; see [CREDITS.md](CREDITS.md) for credits, how the hack's source is used, and the disclaimer.
