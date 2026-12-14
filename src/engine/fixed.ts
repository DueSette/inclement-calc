// The game's 4.12 fixed-point arithmetic (include/battle_util.h, battle_util.c MulModifier / ApplyModifier).

/** UQ_4_12(n): (u16)(n * 4096), truncated. */
export const uq = (n: number): number => Math.trunc(n * 4096) & 0xffff;

const ROUND = 1 << 11;

/** MulModifier: *modifier = UQ_4_12_TO_INT(*modifier * val + ROUND), stored back in a u16. */
export function mulModifier(modifier: number, val: number): number {
  return Math.floor((modifier * val + ROUND) / 4096) & 0xffff;
}

/** ApplyModifier: UQ_4_12_TO_INT(modifier * val + ROUND), in u32 arithmetic. */
export function applyModifier(modifier: number, val: number): number {
  const n = (modifier * val + ROUND) % 2 ** 32;
  return Math.floor(n / 4096);
}

/** sPercentToModifier[p] = UQ_4_12(p / 100). */
export const percentToModifier = (p: number): number => uq(p / 100);

/** C unsigned integer division. */
export const div = (a: number, b: number): number => Math.trunc(a / b);
