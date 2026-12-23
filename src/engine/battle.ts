// The battle state the damage formula reads: two battlers, their sides and the field.
// Field names follow the game's own state (gBattleMons, gStatuses3, gSideStatuses, gFieldStatuses...).

import type { Stats } from "../data/inclement.ts";

export type Status = "none" | "brn" | "par" | "psn" | "tox" | "slp" | "frz";
export type Gender = "M" | "F" | "N";
export type StageStat = "atk" | "def" | "spa" | "spd" | "spe" | "acc" | "eva";

export interface Battler {
  /** SPECIES_ constant. */
  species: string;
  level: number;
  /** Final stats (stats.hp = max HP). */
  stats: Stats;
  /** Current HP. */
  hp: number;
  /** ABILITY_ constant. */
  ability: string;
  /** ITEM_ constant, or null. */
  item: string | null;
  status: Status;
  /** -6..+6 for each; missing = 0. */
  stages?: Partial<Record<StageStat, number>>;
  /** Type names, when changed in battle (Soak, Roost, Color Change...). Default: the species' types. */
  types?: string[];
  /** Third type (Forest's Curse, Trick-or-Treat). */
  type3?: string;
  gender?: Gender;
  /** For Hidden Power's type. Default all 31. */
  ivs?: Stats;
  friendship?: number;
  /** Volatile states. */
  flashFire?: boolean; // RESOURCE_FLAG_FLASH_FIRE
  charged?: boolean; // STATUS3_CHARGED_UP
  defenseCurl?: boolean;
  minimized?: boolean;
  underground?: boolean;
  underwater?: boolean;
  onAir?: boolean;
  rooted?: boolean;
  smackedDown?: boolean;
  magnetRise?: boolean;
  telekinesis?: boolean;
  embargo?: boolean;
  gastroAcid?: boolean;
  foresight?: boolean;
  miracleEye?: boolean;
  tarShot?: boolean;
  transformed?: boolean;
  unburden?: boolean;
  slowStartActive?: boolean;
  autotomizeCount?: number;
  stockpile?: number;
  /** Took damage and switched in this turn (Stakeout: isFirstTurn == 2). */
  justSwitchedIn?: boolean;
  focusEnergy?: boolean; // STATUS2_FOCUS_ENERGY
  laserFocus?: boolean; // STATUS3_LASER_FOCUS
  leechSeeded?: boolean; // STATUS3_LEECHSEED (end-of-turn damage only)
  /** HP its Leech Seed drains from a seeded foe each turn (1/8 of the foe's max HP); liquidOoze: the foe hurts it instead. */
  leechFrom?: { hp: number; liquidOoze: boolean };
  aquaRing?: boolean; // STATUS3_AQUA_RING
  cursed?: boolean; // STATUS2_CURSED (end-of-turn damage only)
}

export interface Side {
  reflect?: boolean;
  lightScreen?: boolean;
  auroraVeil?: boolean;
  tailwind?: boolean;
  luckyChant?: boolean;
  safeguard?: boolean;
  mist?: boolean;
  /** Entry hazards on this side: they hit a Pokémon switching in here. */
  spikes?: number; // 0-3 layers
  toxicSpikes?: number; // 0-2 layers
  stealthRock?: boolean;
  stickyWeb?: boolean;
}

export type WeatherKind = "none" | "rain" | "sun" | "sand" | "hail" | "strongWinds";
/** "move" = Rain Dance etc. (temporary); "ability" = Drizzle etc. (permanent, B_ABILITY_WEATHER = GEN_3); "primal". */
export type WeatherSource = "move" | "ability" | "primal";
export type Terrain = "none" | "electric" | "grassy" | "misty" | "psychic";

export interface Field {
  weather: WeatherKind;
  weatherSource: WeatherSource;
  terrain: Terrain;
  gravity?: boolean;
  /** No effect on damage; the AI reads it. */
  trickRoom?: boolean;
  magicRoom?: boolean;
  wonderRoom?: boolean;
  ionDeluge?: boolean;
  doubles?: boolean;
  /** Inverse battle: the type chart is turned around (Fire beats Water, immunities become weaknesses). */
  inverse?: boolean;
}

/** Things that depend on the turn order or earlier turns. All default to "no". */
export interface MoveContext {
  isCrit?: boolean;
  /** Attacker moves after the target this turn (Payback, Analytic). */
  movesLast?: boolean;
  /** Attacker moves before the target (Bolt Beak, Fishious Rend). */
  movesFirst?: boolean;
  targetSwitchingOut?: boolean; // Pursuit
  hitByTargetThisTurn?: boolean; // Revenge, Avalanche
  targetHurtThisTurn?: boolean; // Assurance
  allyFaintedLastTurn?: boolean; // Retaliate
  lastMoveFailed?: boolean; // Stomping Tantrum
  statFellThisTurn?: boolean; // Lash Out
  /** Times the same move was used in a row before this one (Echoed Voice, Metronome item). */
  sameMoveTurns?: number;
  furyCutterCount?: number;
  /** Rollout / Ice Ball hit number, 1-5. */
  rolloutHit?: number;
  magnitudePower?: number;
  presentPower?: number;
  /** 2–5 hit moves (Pin Missile, Icicle Spear...): count this many hits instead of the game's odds (Skill Link keeps 5).
   * Triple Kick / Triple Axel: 1–3 hits (default 3). */
  hitCount?: number;
  /** Triple Kick / Triple Axel: power added by the earlier hits. */
  tripleKickPower?: number;
  helpingHand?: boolean;
  meFirst?: boolean;
  /** Counter, Mirror Coat, Metal Burst, Bide: damage the attacker took (of the right category). */
  damageTaken?: number;
  /** Beat Up: species of the party members that can hit (alive, no status), the user included. Default: the user only. */
  beatUpParty?: string[];
  /** Internal: Beat Up's power for one hit. */
  beatUpPower?: number;
  /** CalculateMoveDamage alone, as the AI calls it: no absorbing/blocking abilities, no fixed-damage
   * effects, no "fails without an item" checks, no Beat Up party total. */
  formulaOnly?: boolean;
  /** CalculateMoveDamage's fixedBasePower: skips CalcMoveBasePower and its modifiers. */
  fixedBasePower?: number;
}

export interface Battle {
  field: Field;
  attacker: Battler;
  defender: Battler;
  attackerSide: Side;
  defenderSide: Side;
  /** Doubles: the attacker's and the target's partners, when alive (only their abilities matter here). */
  attackerAlly?: Battler;
  defenderAlly?: Battler;
}
