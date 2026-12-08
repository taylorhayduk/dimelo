import { describe, expect, it } from "vitest";
import { progressView, rng, simulateFacts } from "../src/index.js";

const vocab = Array.from({ length: 2000 }, (_, i) => ({ id: `t:vocab:w${i + 1}`, rank: i + 1, level: i < 500 ? "A1" : i < 1000 ? "A2" : "B1" }));
const grammar = Array.from({ length: 30 }, (_, i) => ({ id: `t:gram:g${i}`, level: ["A1", "A2", "B1"][Math.floor(i / 10)] }));
const input = { vocab, grammar, levels: ["A1", "A2", "B1"], cutoffs: { A1: 500, A2: 1000, B1: 2000 } };

describe("progressView", () => {
  it("is all new with an empty ledger", () => {
    const v = progressView([], input);
    expect(v.vocab.levels).toBe("0".repeat(2000));
    expect(v.vocab.estimate).toBeNull();
    expect(v.vocab.level).toBeNull();
    expect(v.vocab.counts[0]).toBe(2000);
    expect(v.grammar.estimate.level).toBeNull();
  });

  it("encodes levels by rank, whatever order the corpus lists words in", () => {
    const shuffled = [...vocab].reverse();
    const v = progressView([{ itemId: "t:vocab:w1", correct: true }, { itemId: "t:vocab:w3", correct: false }], { ...input, vocab: shuffled });
    expect(v.vocab.levels.slice(0, 4)).toBe("4010");
    expect(v.vocab.tested).toBe(2);
  });

  it("estimates a learner who knows the first 600 words", () => {
    const random = rng(42);
    const items = vocab.filter((_, i) => i % 7 === 0).map((w) => ({ id: w.id, known: w.rank <= 600 }));
    const v = progressView(simulateFacts(random, items), input);
    const e = v.vocab.estimate!;
    expect(e.low).toBeLessThanOrEqual(e.known);
    expect(e.known).toBeGreaterThan(450);
    expect(e.known).toBeLessThan(800);
    expect(v.vocab.level).toBe("A2");
    expect(v.vocab.cefr.map((b) => b.level)).toEqual(["A1", "A2", "B1"]);
    expect(v.vocab.cefr[0].estimated).toBeGreaterThan(v.vocab.cefr[2].estimated);
  });

  it("ignores facts for ids the corpus doesn't have", () => {
    const v = progressView([{ itemId: "t:vocab:gone", correct: true }], input);
    expect(v.vocab.tested).toBe(0);
  });
});
