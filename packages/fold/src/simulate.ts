// A synthetic learner, for tests and the demo view. Deterministic from a seed.
// Nothing here is real user data.

import type { FoldFact } from "./mastery.js";

/** mulberry32: a tiny seeded PRNG. Same seed, same sequence, everywhere. */
export function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface Learner {
  /** P(knows the word at this rank). */
  pKnow: (rank: number) => number;
}

/** sigmoid(a + b * ln(rank / pivot)): the same family the estimator fits. */
export function logisticLearner(a: number, b: number, pivot = 2000): Learner {
  return { pKnow: (r) => 1 / (1 + Math.exp(-(a + b * Math.log(r / pivot)))) };
}

/**
 * Which ranks get tested. "frequent" mimics a trainer that drills common words first
 * (rank r is picked with weight 1/sqrt(r)); "uniform" is a random sample over all ranks.
 */
export function sampleRanks(random: () => number, n: number, total: number, how: "frequent" | "uniform"): number[] {
  const picked = new Set<number>();
  while (picked.size < Math.min(n, total)) {
    const r = how === "uniform"
      ? 1 + Math.floor(random() * total)
      : Math.min(total, Math.max(1, Math.round((1 + random() * (Math.sqrt(total) - 1)) ** 2)));
    picked.add(r);
  }
  return [...picked].sort((a, b) => a - b);
}

/**
 * Facts for a learner: each item is answered 1-4 times; a known item is answered right
 * with probability 0.92, an unknown one with 0.15 (lucky guesses and near misses).
 */
export function simulateFacts(random: () => number, items: { id: string; known: boolean }[]): FoldFact[] {
  const facts: FoldFact[] = [];
  for (const { id, known } of items) {
    const n = 1 + Math.floor(random() * 4);
    for (let i = 0; i < n; i++) facts.push({ itemId: id, correct: random() < (known ? 0.92 : 0.15) });
  }
  // Interleave items the way a session would.
  for (let i = facts.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [facts[i], facts[j]] = [facts[j], facts[i]];
  }
  return facts;
}
