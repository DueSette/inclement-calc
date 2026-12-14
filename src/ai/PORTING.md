# Porting Inclement's AI to TypeScript

The AI decides, each turn, which move the opponent uses or whether it switches. This folder ports that decision
from Inclement Emerald's source (BuffelSaft/pokeemerald @ 93e9673, v1.13), so the calculator can show the
**odds** of each choice. The source files are in `data-source/inclement/` (git-ignored; never commit them).

The source has no licence: we take its **rules** and write our own code. Translate the logic faithfully (same
conditions, same order, same arithmetic, same bugs), but don't paste C text or C comments. Write short comments
in your own words where a rule is surprising. Mark game quirks and bugs with `// Quirk:`.

## Files

| File | Ports | Exports |
| --- | --- | --- |
| `state.ts` | include/battle.h globals and structs | `G` (current state), `C` (numeric #defines), small macros |
| `rng.ts` | `Random()` | `Rng` (exact odds by enumerating random outcomes) |
| `data.ts` | gBattleMoves, gBaseStats, item tables | `gBattleMoves(move)`, `gBaseStats(species)`, `ItemId_*` |
| `bridge.ts` | battle_util.c, battle_main.c, battle_script_commands.c functions the AI calls | same names as C |
| `util_a.ts`, `util_b.ts` | battle_ai_util.c (split at `GetMovesArray`, line 1828) | every function in include/battle_ai_util.h; `util.ts` re-exports both |
| `badMove.ts` | `AI_CheckBadMove` (battle_ai_main.c) | `AI_CheckBadMove` |
| `viability.ts` | `AI_CheckViability` (battle_ai_main.c) | `AI_CheckViability` |
| `passes.ts` | the other score passes in battle_ai_main.c | `AI_TryToFaint`, `AI_DoubleBattle`, `AI_SetupFirstTurn`, `AI_Risky`, `AI_PreferStrongestMove`, `AI_PreferBatonPass`, `AI_HPAware` |
| `switch.ts` | battle_ai_switch_items.c | `ShouldSwitch`, `GetMostSuitableMonToSwitchInto`, `AI_TrySwitchOrUseItem`, ... |
| `main.ts` | ChooseMoveOrAction, BattleAI_SetupAIData, the flag loop; odds | the public API |

Import other AI functions by their C name from the file that owns them (`./bridge.ts`, `./util.ts`,
`./switch.ts`...). Keep **exact C function names and parameter order**, so files written in parallel fit together.
Static C helpers can stay unexported unless another file needs them.

## Conventions

- **Globals:** `gBattleMons[b]` → `G.battleMons[b]`; `gStatuses3[b]` → `G.statuses3[b]`;
  `gDisableStructs[b].x` → `G.disableStructs[b].x`; `gSideStatuses[side]` → `G.sideStatuses[side]`;
  `gFieldStatuses` → `G.fieldStatuses`; `gBattleWeather` → `G.battleWeather`; `BATTLE_HISTORY->x` → `G.history.x`;
  `AI_THINKING_STRUCT->x` → `G.ai.x`; `AI_DATA->x` → `G.ai.data.x`; `gBattleStruct->x` → `G.battleStruct.x`;
  `gBattleResources->flags->flags[b]` → `G.resourceFlags[b]`; `gPlayerParty`/`gEnemyParty` → `G.playerParty`/`G.enemyParty`
  (`GetMonData(&party[i], MON_DATA_HP)` → `party[i].hp`, `MON_DATA_SPECIES2` → `species`, `MON_DATA_HELD_ITEM` →
  `heldItem`, `MON_DATA_STATUS` → `status`, `MON_DATA_IS_EGG` → `isEgg`, `MON_DATA_ABILITY_NUM` → `abilityNum`,
  `MON_DATA_MOVE1 + i` → `moves[i]`, `MON_DATA_PP1 + i` → `pp[i]`). A party slot past the end of the array is empty
  (species `"SPECIES_NONE"`): check `i < party.length`.
- **Constants:** numeric `#define`s are on `C`: `C.STATUS1_SLEEP`, `C.STATUS2_SUBSTITUTE`, `C.STATUS3_ROOTED`,
  `C.SIDE_STATUS_REFLECT`, `C.STATUS_FIELD_TRICK_ROOM`, `C.WEATHER_RAIN_ANY`, `C.AI_FLAG_CHECK_FOE`,
  `C.AI_EFFECTIVENESS_x2`, `C.MOVE_POWER_BEST`, `C.B_SOUL_DEW_BOOST`, `C.GEN_7`... (see
  `data-source/generated/inclement/constants.json`; run `npm run data:build` if it is missing). Stat indices,
  `MAX_MON_MOVES`, `PARTY_SIZE`, `B_SIDE_*` are exported from `state.ts`.
- **Ids are strings:** moves `"MOVE_TACKLE"`, abilities `"ABILITY_LEVITATE"`, items `"ITEM_LEFTOVERS"`, hold effects
  `"HOLD_EFFECT_LEFTOVERS"`, move effects `"EFFECT_HIT"`, species `"SPECIES_SWAMPERT"`, targets
  `"MOVE_TARGET_BOTH"`, move flags `"FLAG_SOUND"`. Empty: `"MOVE_NONE"`, `"ABILITY_NONE"`, `"ITEM_NONE"`,
  `"HOLD_EFFECT_NONE"`. **Types are names:** `TYPE_FIRE` → `"Fire"`, `TYPE_MYSTERY` → `"Mystery"`.
  Splits: `"SPLIT_PHYSICAL"`, `"SPLIT_SPECIAL"`, `"SPLIT_STATUS"`.
- **Move data:** `gBattleMoves[move].power` → `gBattleMoves(move).power`; `gBattleMoves[move].flags & FLAG_X` →
  `moveHasFlag(move, "FLAG_X")`. `gBaseStats[species].baseSpeed` → `gBaseStats(species).baseSpeed`.
- **Battlers:** numbers 0–3 as in the game (0 player left, 1 opponent left, 2 player right, 3 opponent right).
  `GetBattlerSide`, `BATTLE_PARTNER`, `BATTLE_OPPOSITE`, `FOE`, `IsBattlerAlive`, `IsDoubleBattle`, `gBitTable`
  are in `state.ts`.
- **Random:** never use `Math.random`. `Random() % n` → `G.rng.mod(n)`. When the result is only compared, use one
  yes/no choice instead: `Random() % 100 < 30` → `G.rng.below(100, 30)`; `Random() % 3 == 0` → `G.rng.below(3, 1)`;
  `Random() & 1` → `G.rng.below(2, 1)`. Keep the number and order of random calls as in the C: each is a branch in
  the odds. `AI_RandLessThan(v)` is in util and is `G.rng.below(255, v)`.
- **Integers:** C integer division truncates: use `idiv(a, b)` from `state.ts` (or `Math.floor` when both are
  non-negative). Keep u8/u16/s8 wrap-arounds where the C relies on them (`toU8`, `toU16`, `toS8`). Scores are
  plain numbers inside a pass; `main.ts` stores them as s8 like the game.
- **Score macros:** `RETURN_SCORE_PLUS(x)` → `return score + x;`, `RETURN_SCORE_MINUS(x)` → `return score - x;`.
- **Things we don't model** (Dynamax, Z-moves, raids, Battle Palace/Arena/Factory, link battles, recorded battles,
  Safari): treat as "no / not active" and add a `// Not modelled:` comment.
- If something can't be ported faithfully, write the closest safe version, mark it `// TODO(port):` with the
  reason, and list it in your report.

## Checking

`npx tsc --noEmit -p .` type-checks everything (errors from AI files someone else is still writing are expected
while the port is in progress; your own file should have none of its own). Don't commit; the user runs git.

## Build switches

Inclement builds with `BUGFIX` and `UBFIX` on (`include/config.h`); none of their blocks touch the AI or the damage
formula. `include/global.h` defines `BATTLE_ENGINE`, `POKEMON_EXPANSION`, `ITEM_EXPANSION` and `REBALANCED_VERSION`
unconditionally (read on GitHub; the file isn't downloaded). Code under `#ifdef` of these is ported and the `#ifndef`
branches are left out.
