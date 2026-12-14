// Reads an Inclement Emerald save (.sav, 128 KB) into the NuzDiary hand-off shape (src/handoff.ts), so a save and
// a NuzDiary link import the same way.
//
// Adapted from NuzDiary's src/saves/gen3.ts (same author, MIT): slots, sections, checksums, text and the
// encrypted Pokémon blocks are as there. What's different for Inclement (include/pokemon.h,
// include/global.h @ 93e9673):
// - species, item and move numbers are kept raw and decoded with Inclement's own tables;
// - the nature is stored in the Misc block (bits 10-14 of the u16 at +0x02), not taken from personality % 25;
// - the ability slot is bits 5-6 of the u32 at Misc +0x08;
// - also read: held item, EVs, IVs, and for the party current HP and status;
// - the difficulty is in SaveBlock2 (bits 11-14 of the u16 at 0x14: Normal, Hard, Challenge, Insanity).

import { species } from "./data/inclement.ts";
import type { HandoffMon } from "./handoff.ts";

export const SAVE_SIZE = 0x20000;

const S = {
  slotSize: 0xe000,
  sectorSize: 0x1000,
  sectorCount: 14,
  sectorData: 0xf80,
  checksummed: [0xf2c, 0xf80, 0xf80, 0xf80, 0xf08, 0xf80, 0xf80, 0xf80, 0xf80, 0xf80, 0xf80, 0xf80, 0xf80, 0x7d0],
  footerId: 0xff4,
  footerChecksum: 0xff6,
  footerSignature: 0xff8,
  footerCounter: 0xffc,
  signature: 0x08012025,
  playerName: 0x00,
  trainerId: 0x0a,
  options: 0x14,
  partyCount: 0x234,
  party: 0x238,
  boxes: 0x04,
  boxCount: 14,
  boxCapacity: 30,
  boxMonSize: 80,
  partyMonSize: 100,
} as const;

export const DIFFICULTIES = ["Normal", "Hard", "Challenge", "Insanity"];

const u16 = (b: Uint8Array, at: number) => b[at] | (b[at + 1] << 8);
const u32 = (b: Uint8Array, at: number) => (b[at] | (b[at + 1] << 8) | (b[at + 2] << 16) | (b[at + 3] << 24)) >>> 0;

export function sectionChecksum(bytes: Uint8Array, from: number, length: number): number {
  let sum = 0;
  for (let i = 0; i < length; i += 4) sum = (sum + u32(bytes, from + i)) >>> 0;
  return ((sum >>> 16) + (sum & 0xffff)) & 0xffff;
}

// ---------- Text ----------
const CHARS: Record<number, string> = {
  0x00: " ", 0x1b: "é", 0xab: "!", 0xac: "?", 0xad: ".", 0xae: "-", 0xb0: "…", 0xb1: "“", 0xb2: "”",
  0xb3: "‘", 0xb4: "'", 0xb5: "♂", 0xb6: "♀", 0xb8: ",", 0xba: "/",
};
for (let i = 0; i < 10; i++) CHARS[0xa1 + i] = String(i);
for (let i = 0; i < 26; i++) {
  CHARS[0xbb + i] = String.fromCharCode(65 + i);
  CHARS[0xd5 + i] = String.fromCharCode(97 + i);
}
export function decodeText(bytes: Uint8Array, at: number, length: number): string {
  let text = "";
  for (let i = at; i < at + length && bytes[i] !== 0xff; i++) text += CHARS[bytes[i]] ?? "";
  return text;
}
/** For tests (building saves) */
export function encodeText(text: string): number[] {
  const byChar = new Map(Object.entries(CHARS).map(([code, c]) => [c, Number(code)]));
  return [...text].map((c) => byChar.get(c) ?? 0x00);
}

// ---------- Slots ----------
interface Slot {
  counter: number;
  sections: Map<number, number>;
}
function readSlot(bytes: Uint8Array, start: number): Slot | undefined {
  const sections = new Map<number, number>();
  let counter = -1;
  for (let s = 0; s < S.sectorCount; s++) {
    const at = start + s * S.sectorSize;
    if (u32(bytes, at + S.footerSignature) !== S.signature) return undefined;
    const id = u16(bytes, at + S.footerId);
    if (id >= S.sectorCount || sections.has(id)) return undefined;
    if (sectionChecksum(bytes, at, S.checksummed[id]) !== u16(bytes, at + S.footerChecksum)) return undefined;
    const c = u32(bytes, at + S.footerCounter);
    if (counter !== -1 && c !== counter) return undefined;
    counter = c;
    sections.set(id, at);
  }
  return { counter, sections };
}
function joinSections(bytes: Uint8Array, slot: Slot, first: number, last: number): Uint8Array {
  const out = new Uint8Array((last - first + 1) * S.sectorData);
  for (let id = first; id <= last; id++) {
    const at = slot.sections.get(id)!;
    out.set(bytes.subarray(at, at + S.sectorData), (id - first) * S.sectorData);
  }
  return out;
}

// ---------- Levels of boxed Pokémon (they store experience only) ----------
function experienceFor(rate: string, n: number): number {
  const cube = n ** 3;
  switch (rate) {
    case "GROWTH_SLOW": return Math.floor((5 * cube) / 4);
    case "GROWTH_FAST": return Math.floor((4 * cube) / 5);
    case "GROWTH_MEDIUM_SLOW": return Math.floor((6 * cube) / 5) - 15 * n * n + 100 * n - 140;
    case "GROWTH_ERRATIC":
      if (n <= 50) return Math.floor((cube * (100 - n)) / 50);
      if (n <= 68) return Math.floor((cube * (150 - n)) / 100);
      if (n <= 98) return Math.floor((cube * Math.floor((1911 - 10 * n) / 3)) / 500);
      return Math.floor((cube * (160 - n)) / 100);
    case "GROWTH_FLUCTUATING":
      if (n <= 15) return Math.floor((cube * (Math.floor((n + 1) / 3) + 24)) / 50);
      if (n <= 36) return Math.floor((cube * (n + 14)) / 50);
      return Math.floor((cube * (Math.floor(n / 2) + 32)) / 50);
    default: return cube; // medium fast
  }
}
export function levelFromExperience(rate: string, exp: number): number {
  let level = 1;
  while (level < 100 && exp >= experienceFor(rate, level + 1)) level++;
  return level;
}
export const experienceAtLevel = (rate: string, level: number) => (level <= 1 ? 0 : experienceFor(rate, level));

// ---------- Pokémon ----------
const BLOCK_ORDERS = [
  "GAEM", "GAME", "GEAM", "GEMA", "GMAE", "GMEA", "AGEM", "AGME", "AEGM", "AEMG", "AMGE", "AMEG",
  "EGAM", "EGMA", "EAGM", "EAMG", "EMGA", "EMAG", "MGAE", "MGEA", "MAGE", "MAEG", "MEGA", "MEAG",
];

const SPECIES_BY_ID = new Map(Object.entries(species).map(([k, v]) => [v.id, k]));

export interface SaveMon extends HandoffMon {
  /** Party only: current HP and the status word's meaning. */
  hp?: number;
  status?: "none" | "slp" | "psn" | "brn" | "frz" | "par" | "tox";
}

function statusOf(word: number): SaveMon["status"] {
  if (word & 0x7) return "slp";
  if (word & 0x80) return "tox";
  if (word & 0x8) return "psn";
  if (word & 0x10) return "brn";
  if (word & 0x20) return "frz";
  if (word & 0x40) return "par";
  return "none";
}

/** null for an empty slot, an Egg or a corrupted Pokémon; "unknown" for a species number Inclement doesn't have. */
function readMon(bytes: Uint8Array, at: number, inParty: boolean): SaveMon | null | "unknown" {
  const pid = u32(bytes, at);
  const otId = u32(bytes, at + 0x04);
  const flags = bytes[at + 0x13];
  if (!(flags & 0x02) || flags & 0x01) return null; // no species / bad egg

  const key = (pid ^ otId) >>> 0;
  const data = new Uint8Array(48);
  for (let i = 0; i < 48; i += 4) {
    const word = (u32(bytes, at + 0x20 + i) ^ key) >>> 0;
    data[i] = word & 0xff;
    data[i + 1] = (word >>> 8) & 0xff;
    data[i + 2] = (word >>> 16) & 0xff;
    data[i + 3] = word >>> 24;
  }
  let checksum = 0;
  for (let i = 0; i < 48; i += 2) checksum = (checksum + u16(data, i)) & 0xffff;
  if (checksum !== u16(bytes, at + 0x1c)) return null;

  const order = BLOCK_ORDERS[pid % 24];
  const block = (letter: string) => order.indexOf(letter) * 12;
  const g = block("G"), a = block("A"), e = block("E"), m = block("M");

  const ivWord = u32(data, m + 0x04);
  if (ivWord & (1 << 30)) return null; // an Egg
  const raw = u16(data, g);
  if (raw === 0) return null;
  const sp = SPECIES_BY_ID.get(raw);
  if (!sp) return "unknown";

  const nickname = decodeText(bytes, at + 0x08, 10);
  const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  const iv = (shift: number) => (ivWord >>> shift) & 0x1f;
  const mon: SaveMon = {
    pid,
    species: raw,
    nickname: plain(nickname) === plain(species[sp].name) ? undefined : nickname,
    level: inParty ? bytes[at + 0x54] : levelFromExperience(species[sp].growthRate, u32(data, g + 0x04)),
    nature: (u16(data, m + 0x02) >>> 10) & 0x1f,
    abilityNum: (u32(data, m + 0x08) >>> 5) & 0x3,
    item: u16(data, g + 0x02),
    moves: [0, 2, 4, 6].map((o) => u16(data, a + o)).filter((x) => x !== 0),
    evs: { hp: data[e], atk: data[e + 1], def: data[e + 2], spe: data[e + 3], spa: data[e + 4], spd: data[e + 5] },
    ivs: { hp: iv(0), atk: iv(5), def: iv(10), spe: iv(15), spa: iv(20), spd: iv(25) },
  };
  if (inParty) {
    mon.status = statusOf(u32(bytes, at + 0x50));
    mon.hp = u16(bytes, at + 0x56);
  }
  return mon;
}

export interface InclementSave {
  trainer: string;
  trainerId: number;
  difficulty: string;
  party: SaveMon[];
  /** Box i is boxes[i - 1]. */
  boxes: SaveMon[][];
  /** Pokémon whose species number isn't one of Inclement's (another game's save?). */
  unknown: number;
}

export class SaveError extends Error {}

export function readSave(bytes: Uint8Array): InclementSave {
  if (bytes.length < SAVE_SIZE) throw new SaveError("This file is too small for a Game Boy Advance save (it should be 128 KB).");
  const slot = [readSlot(bytes, 0), readSlot(bytes, S.slotSize)].filter((x): x is Slot => !!x).sort((x, y) => y.counter - x.counter)[0];
  if (!slot) throw new SaveError("This isn't an Emerald-based save, or it's damaged.");
  const trainer = slot.sections.get(0)!;
  const player = joinSections(bytes, slot, 1, 4);
  const pc = joinSections(bytes, slot, 5, 13);
  let unknown = 0;
  const keep = (x: SaveMon | null | "unknown", list: SaveMon[]) => {
    if (x === "unknown") unknown++;
    else if (x) list.push(x);
  };
  const party: SaveMon[] = [];
  for (let i = 0; i < Math.min(player[S.partyCount], 6); i++) keep(readMon(player, S.party + i * S.partyMonSize, true), party);
  const boxes: SaveMon[][] = [];
  for (let b = 0; b < S.boxCount; b++) {
    const list: SaveMon[] = [];
    for (let i = 0; i < S.boxCapacity; i++) keep(readMon(pc, S.boxes + (b * S.boxCapacity + i) * S.boxMonSize, false), list);
    boxes.push(list);
  }
  return {
    trainer: decodeText(bytes, trainer + S.playerName, 8),
    trainerId: u32(bytes, trainer + S.trainerId) & 0xffff,
    difficulty: DIFFICULTIES[(u16(bytes, trainer + S.options) >>> 11) & 0xf] ?? "Normal",
    party,
    boxes,
    unknown,
  };
}
