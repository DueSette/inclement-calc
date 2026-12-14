// The game's Random() returns a u16 (0..65535). The AI only ever reduces it (Random() % n, comparisons), so
// each use here is one choice with exact odds. enumerate() runs a decision once per combination of choices
// (depth-first) and weights each outcome by its probability; when there are too many combinations it falls
// back to sampling with a fixed seed.

const RANDOM_RANGE = 65536;

/** How long to try exact odds before sampling, and how much to sample. */
export interface Budget {
  maxRuns?: number;
  exactMs?: number;
  maxSamples?: number;
  minSamples?: number;
  sampleMs?: number;
}

const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

export interface Outcomes<T> {
  outcomes: { result: T; p: number }[];
  /** false when there were too many combinations and the odds come from sampling. */
  exact: boolean;
}

/** Probability that Random() % n === k. */
export function modProb(n: number, k: number): number {
  return (Math.floor(RANDOM_RANGE / n) + (k < RANDOM_RANGE % n ? 1 : 0)) / RANDOM_RANGE;
}
/** Probability that Random() % n < k. */
export function belowProb(n: number, k: number): number {
  if (k <= 0) return 0;
  if (k >= n) return 1;
  let p = 0;
  for (let j = 0; j < k; j++) p += modProb(n, j);
  return p;
}

export class Rng {
  private path: number[] = [];
  private probs: number[][] = [];
  private depth = 0;
  weight = 1;
  private sampler: (() => number) | null = null;

  /** Picks an outcome index with the given probabilities. */
  choose(probs: number[]): number {
    const d = this.depth++;
    let i: number;
    if (this.sampler) {
      let r = this.sampler();
      i = 0;
      while (i < probs.length - 1 && r >= probs[i]) r -= probs[i++];
    } else {
      if (d < this.path.length) i = this.path[d];
      else {
        i = probs.findIndex((p) => p > 0);
        this.path.push(i);
      }
      this.probs[d] = probs;
    }
    this.weight *= probs[i];
    return i;
  }

  /** Random() % n */
  mod(n: number): number {
    return this.choose(Array.from({ length: n }, (_, k) => modProb(n, k)));
  }
  /** (Random() % n) < k, as one yes/no choice. */
  below(n: number, k: number): boolean {
    const p = belowProb(n, k);
    if (p <= 0) return false;
    if (p >= 1) return true;
    return this.choose([p, 1 - p]) === 0;
  }
  /** A yes/no choice with probability p. */
  chance(p: number): boolean {
    if (p <= 0) return false;
    if (p >= 1) return true;
    return this.choose([p, 1 - p]) === 0;
  }

  /** Moves to the next combination; false when all are done. */
  private advance(): boolean {
    this.path.length = this.depth; // drop choices the last run never reached
    for (let d = this.path.length - 1; d >= 0; d--) {
      const probs = this.probs[d];
      let next = this.path[d] + 1;
      while (next < probs.length && probs[next] <= 0) next++;
      if (next < probs.length) {
        this.path[d] = next;
        this.path.length = d + 1;
        return true;
      }
    }
    return false;
  }

  private reset() {
    this.depth = 0;
    this.weight = 1;
  }

  /**
   * Runs fn for every combination of random outcomes and returns each result with its probability.
   * fn must rebuild any state it changes: it is called once per combination.
   */
  static enumerate<T>(fn: (rng: Rng) => T, budget: Budget = {}): Outcomes<T> {
    const { maxRuns = 2000, exactMs = 600 } = budget;
    const start = now();
    const rng = new Rng();
    const out: { result: T; p: number }[] = [];
    for (let runs = 0; ; runs++) {
      if (runs >= maxRuns || now() - start > exactMs) return { outcomes: Rng.sample(fn, budget), exact: false };
      rng.reset();
      const result = fn(rng);
      out.push({ result, p: rng.weight });
      if (!rng.advance()) return { outcomes: out, exact: true };
    }
  }

  /** Monte Carlo fallback with a fixed seed (mulberry32). */
  static sample<T>(fn: (rng: Rng) => T, budget: Budget = {}): { result: T; p: number }[] {
    const { maxSamples = 4000, minSamples = 300, sampleMs = 1500 } = budget;
    const start = now();
    let seed = 0x1234567;
    const next = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = seed;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const out: { result: T; p: number }[] = [];
    while (out.length < maxSamples && (out.length < minSamples || now() - start < sampleMs)) {
      const rng = new Rng();
      rng.sampler = next;
      out.push({ result: fn(rng), p: 0 });
    }
    for (const o of out) o.p = 1 / out.length;
    return out;
  }
}
