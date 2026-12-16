// Saves are built byte by byte here (as in NuzDiary's tests): no real save files in the repo.
import { test } from "node:test";
import assert from "node:assert/strict";
import { items, moves, species } from "./data/inclement.ts";
import { encodeText, experienceAtLevel, readSave, SAVE_SIZE, SaveError, sectionChecksum } from "./saveFile.ts";
import { decodeHandoff } from "./handoff.ts";

const ORDERS = [
  "GAEM", "GAME", "GEAM", "GEMA", "GMAE", "GMEA", "AGEM", "AGME", "AEGM", "AEMG", "AMGE", "AMEG",
  "EGAM", "EGMA", "EAGM", "EAMG", "EMGA", "EMAG", "MGAE", "MGEA", "MAGE", "MAEG", "MEGA", "MEAG",
];
const put16 = (b: Uint8Array, at: number, v: number) => { b[at] = v & 0xff; b[at + 1] = (v >>> 8) & 0xff; };
const put32 = (b: Uint8Array, at: number, v: number) => { put16(b, at, v & 0xffff); put16(b, at + 2, v >>> 16); };
const get32 = (b: Uint8Array, at: number) => (b[at] | (b[at + 1] << 8) | (b[at + 2] << 16) | (b[at + 3] << 24)) >>> 0;

interface Mon {
  sp: string; pid: number; nickname: string; level: number; nature: number; abilityNum?: number; item?: string;
  moves?: string[]; evs?: number[]; ivs?: number[]; egg?: boolean; hp?: number; status?: number; raw?: number;
}

function encodeMon(m: Mon, size: number): Uint8Array {
  const out = new Uint8Array(size);
  const otId = 0x0001_3039;
  put32(out, 0, m.pid);
  put32(out, 4, otId);
  out.fill(0xff, 0x08, 0x12);
  out.set(encodeText(m.nickname), 0x08);
  out[0x12] = 2;
  out[0x13] = 0x02;
  out.fill(0xff, 0x14, 0x1b);
  const b: Record<string, Uint8Array> = { G: new Uint8Array(12), A: new Uint8Array(12), E: new Uint8Array(12), M: new Uint8Array(12) };
  put16(b.G, 0, m.raw ?? species[m.sp].id!);
  put16(b.G, 2, m.item ? items[m.item].id! : 0);
  put32(b.G, 4, experienceAtLevel(species[m.sp].growthRate, m.level));
  (m.moves ?? []).forEach((mv, i) => put16(b.A, i * 2, moves[mv].id!));
  (m.evs ?? []).forEach((v, i) => (b.E[i] = v)); // HP, Atk, Def, Spe, SpA, SpD
  put16(b.M, 2, m.level | (3 << 7) | (m.nature << 10));
  const ivs = m.ivs ?? [31, 31, 31, 31, 31, 31];
  put32(b.M, 4, (ivs.reduce((w, v, i) => w | (v << (i * 5)), 0) | (m.egg ? 1 << 30 : 0)) >>> 0);
  put32(b.M, 8, (4 | ((m.abilityNum ?? 0) << 5)) >>> 0);
  const data = new Uint8Array(48);
  [...ORDERS[m.pid % 24]].forEach((l, i) => data.set(b[l], i * 12));
  let checksum = 0;
  for (let i = 0; i < 48; i += 2) checksum = (checksum + (data[i] | (data[i + 1] << 8))) & 0xffff;
  put16(out, 0x1c, checksum);
  const key = (m.pid ^ otId) >>> 0;
  for (let i = 0; i < 48; i += 4) put32(out, 0x20 + i, (get32(data, i) ^ key) >>> 0);
  if (size === 100) {
    put32(out, 0x50, m.status ?? 0);
    out[0x54] = m.level;
    put16(out, 0x56, m.hp ?? 100);
  }
  return out;
}

function buildSave(party: Mon[], boxes: Record<number, Mon[]>, difficulty = 1): Uint8Array {
  const DATA = 0xf80;
  const trainer = new Uint8Array(DATA);
  trainer.fill(0xff, 0, 8);
  trainer.set(encodeText("ANDRI"), 0);
  put32(trainer, 0x0a, 0x0001_3039);
  put16(trainer, 0x14, (difficulty << 12) | (1 << 11) | 0x2a3); // difficulty in bits 12-15, other options below it
  const player = new Uint8Array(4 * DATA);
  player[0x234] = party.length;
  party.forEach((m, i) => player.set(encodeMon(m, 100), 0x238 + i * 100));
  const pc = new Uint8Array(9 * DATA);
  for (const [box, mons] of Object.entries(boxes)) mons.forEach((m, i) => pc.set(encodeMon(m, 80), 4 + ((Number(box) - 1) * 30 + i) * 80));
  const chunk = (buf: Uint8Array, i: number) => buf.subarray(i * DATA, (i + 1) * DATA);
  const sections = [trainer, ...[0, 1, 2, 3].map((i) => chunk(player, i)), ...[0, 1, 2, 3, 4, 5, 6, 7, 8].map((i) => chunk(pc, i))];
  const checksummed = [0xf2c, 0xf80, 0xf80, 0xf80, 0xf08, 0xf80, 0xf80, 0xf80, 0xf80, 0xf80, 0xf80, 0xf80, 0xf80, 0x7d0];
  const save = new Uint8Array(SAVE_SIZE).fill(0xff);
  sections.forEach((d, id) => {
    const at = 0xe000 + ((id + 5) % 14) * 0x1000; // second slot, rotated like the game does
    save.set(d, at);
    put16(save, at + 0xff4, id);
    put16(save, at + 0xff6, sectionChecksum(save, at, checksummed[id]));
    put32(save, at + 0xff8, 0x08012025);
    put32(save, at + 0xffc, 7);
  });
  return save;
}

test("save: party and boxes with Inclement's own numbers, stored nature, ability slot, item, EVs, IVs", () => {
  const save = buildSave(
    [{ sp: "SPECIES_KINGDRA", pid: 1001, nickname: "Splash", level: 40, nature: 15, abilityNum: 1, item: "ITEM_LEFTOVERS",
       moves: ["MOVE_SURF", "MOVE_DRAGON_PULSE"], evs: [4, 0, 0, 252, 252, 0], ivs: [31, 0, 30, 29, 28, 27], hp: 77, status: 0x10 }],
    {
      1: [{ sp: "SPECIES_GROOKEY", pid: 2002, nickname: "GROOKEY", level: 23, nature: 13, moves: ["MOVE_BRANCH_POKE"] },
          { sp: "SPECIES_ROTOM_WASH", pid: 3003, nickname: "ROTOM", level: 35, nature: 0 },
          { sp: "SPECIES_PIKACHU", pid: 4004, nickname: "EGG", level: 5, nature: 0, egg: true }],
      3: [{ sp: "SPECIES_BRELOOM", pid: 5005, nickname: "Shroom", level: 39, nature: 3, raw: 9999 }],
    },
    2,
  );
  const s = readSave(save);
  assert.equal(s.trainer, "ANDRI");
  assert.equal(s.trainerId, 12345);
  assert.equal(s.difficulty, "Challenge");
  assert.equal(s.party.length, 1);
  const k = s.party[0];
  assert.equal(k.nickname, "Splash");
  assert.equal(k.species, species.SPECIES_KINGDRA.id);
  assert.equal(k.nature, 15); // stored, not 1001 % 25
  assert.equal(k.abilityNum, 1);
  assert.equal(k.item, items.ITEM_LEFTOVERS.id);
  assert.deepEqual(k.evs, { hp: 4, atk: 0, def: 0, spe: 252, spa: 252, spd: 0 });
  assert.deepEqual(k.ivs, { hp: 31, atk: 0, def: 30, spe: 29, spa: 28, spd: 27 });
  assert.equal(k.hp, 77);
  assert.equal(k.status, "brn");
  // Box 1: Grookey (species 810, not a Mega), Rotom-Wash at its level from experience; the Egg is skipped.
  assert.deepEqual(s.boxes[0].map((m) => [m.species, m.level, m.nickname]), [
    [species.SPECIES_GROOKEY.id, 23, undefined], [species.SPECIES_ROTOM_WASH.id, 35, undefined]]);
  assert.equal(s.unknown, 1); // the made-up species number in box 3

  // Through the hand-off decoder, as the page does.
  const d = decodeHandoff({ v: 1, mons: [...s.party, ...s.boxes.flat()] });
  assert.deepEqual(d.errors, []);
  assert.equal(d.mons[0].mon.ability, species.SPECIES_KINGDRA.abilities[1]);
  assert.equal(d.mons[0].mon.nature, "Modest");
  assert.equal(d.mons[1].mon.species, "SPECIES_GROOKEY");
  assert.equal(d.mons[1].mon.nature, "Jolly");
});

test("save: wrong files", () => {
  assert.throws(() => readSave(new Uint8Array(100)), SaveError);
  assert.throws(() => readSave(new Uint8Array(SAVE_SIZE)), SaveError);
});
