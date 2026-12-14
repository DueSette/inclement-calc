# Credits and licences

Inclement Calc is an unofficial, non-commercial fan tool for the ROM hack **Pokémon Inclement Emerald**.

## Inclement Emerald

- **Pokémon Inclement Emerald** by **BuffelSaft** (Buffel Saft).
  Source: <https://github.com/BuffelSaft/pokeemerald> (v1.13, commit `93e9673`).
  Thread, with the hack's own full credits: <https://www.pokecommunity.com/threads/457039>.
- Inclement Emerald is built on:
  - **pret/pokeemerald**, the Pokémon Emerald decompilation: <https://github.com/pret/pokeemerald>
  - **Rom Hacking Hideout's pokeemerald-expansion** (RHH): <https://github.com/rh-hideout/pokeemerald-expansion>

  Thanks to everyone who contributed to these projects.

### How this project uses the source

The Inclement Emerald repository has no licence file. This project therefore **copies no files and no code**
from it:

- The calculator's damage formula and AI are **our own TypeScript code**. It reimplements the hack's rules
  (formulas, conditions, odds), read from the source.
- Game data (species, moves, abilities, items, trainer teams) is **not stored in this repository**.
  `npm run data:download` fetches the source files to `data-source/` (git-ignored) on your own machine, and
  `npm run data:build` extracts the facts from them. The published page includes that extracted data so it can
  calculate.

If you are an author of Inclement Emerald or of the projects above and want something changed, credited
differently or removed, please open an issue.

## Code

- This project's code: MIT licence, see [LICENSE](LICENSE).
- Built with [React](https://react.dev) (MIT), [Vite](https://vite.dev) (MIT) and
  [TypeScript](https://www.typescriptlang.org) (Apache 2.0).
- No code from Smogon's damage calculator remains (it was used in an early draft and then removed).

## Artwork

The calculator shows no artwork, sprites or icons, and none is stored here. If sprites are added later, they
will be loaded at runtime from a source that allows it, credited here and on the page.

## Pokémon

Pokémon and all related names are trademarks of Nintendo, Game Freak, Creatures Inc. and The Pokémon Company.
This project is not affiliated with or endorsed by them. It contains no ROMs or game files and does not help
anyone obtain them.
