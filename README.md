# inclement-calc

A damage calculator for the ROM hack **Inclement Emerald** (v1.13), as a static site.
Damage numbers come from [`@smogon/calc`](https://github.com/smogon/damage-calc) (MIT), with Inclement's changes layered on top.
The AI predictions are our own code: how likely the AI is to switch out, which Pokémon it sends in, and how likely it is to pick each move.
They follow the rules in Inclement's source ([BuffelSaft/pokeemerald](https://github.com/BuffelSaft/pokeemerald)).
That repo has no licence, so we read it for the rules and copy none of its code.

## Run

```bash
npm install
npm run dev      # local dev server
npm run build    # type-check + production build into dist/
```

Production builds use the base path `/inclement-calc/` for GitHub Pages.

## Status

1. ✅ Skeleton: Vite + React + TypeScript, Smogon calc wired in (Gen 8 placeholder data).
2. Inclement's data from its source: species (incl. forms 810–905), moves, abilities, items, trainer teams + AI flags.
3. AI: switch-out odds, switch-in choice, per-move odds.
4. Check against the game in an emulator.
5. Host on GitHub Pages.

The background and the map of Inclement's AI source are in `INCLEMENT-CALC-HANDOVER.md` in the NuzDiary repo.
