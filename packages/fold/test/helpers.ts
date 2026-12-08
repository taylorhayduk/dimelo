import type { SchedCorpus } from "../src/schedule.js";
import type { SchedFact } from "../src/spacing.js";

export const T0 = Date.UTC(2026, 11, 1, 9, 0, 0);
export const DAY = 86_400_000;

/** n vocab items ranked 1..n, plus a tiny grammar chain: a -> b -> c, and d (tagged es:gender:noun). */
export function fakeCorpus(n = 1000): SchedCorpus {
  return {
    vocab: Array.from({ length: n }, (_, i) => ({
      id: `es:vocab:w${i + 1}:noun`,
      rank: i + 1,
      priority: Math.max(1, Math.round(100 - 10 * Math.log(i + 1))),
      level: i < 300 ? "A1" : "A2",
      prerequisites: [],
    })),
    grammar: [
      { id: "es:gram:a", level: "A1", prerequisites: [], errorTags: ["es:number:plural-form"] },
      { id: "es:gram:b", level: "A1", prerequisites: ["es:gram:a"], errorTags: [] },
      { id: "es:gram:c", level: "A2", prerequisites: ["es:gram:b", "es:vocab:w1:noun"], errorTags: [] },
      { id: "es:gram:d", level: "A2", prerequisites: [], errorTags: ["es:gender:noun"] },
    ],
  };
}

export const w = (rank: number) => `es:vocab:w${rank}:noun`;

let seq = 0;
export function fact(itemId: string, correct: boolean, at: number, extra: Partial<SchedFact> = {}): SchedFact {
  seq++;
  return { id: seq, attemptId: `att-${seq}`, itemId, correct, createdAt: new Date(at), errorTags: [], ...extra };
}
