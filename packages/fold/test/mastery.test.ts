import { describe, expect, it } from "vitest";
import { ACTIVE, combine, emptyMastery, foldMastery, levelOf, ofFact, rng, summarize, type FoldFact } from "../src/index.js";

const f = (itemId: string, correct: boolean): FoldFact => ({ itemId, correct });

describe("mastery levels", () => {
  it("starts every item at new", () => {
    expect(levelOf(foldMastery([]), "es:vocab:casa:noun")).toBe(0);
  });

  it("puts a word right the first time straight at active", () => {
    expect(levelOf(foldMastery([f("x", true)]), "x")).toBe(ACTIVE);
  });

  it("puts a first miss at seen, never back to new", () => {
    const s = foldMastery([f("x", false), f("x", false), f("x", false)]);
    expect(levelOf(s, "x")).toBe(1);
  });

  it("moves up one on a right answer and down two on a miss, capped at mastered", () => {
    const s = foldMastery([f("x", false), f("x", true), f("x", true)]); // 1 -> 2 -> 3
    expect(levelOf(s, "x")).toBe(3);
    const t = foldMastery([f("y", true), f("y", true), f("y", true), f("y", true), f("y", false)]); // 4,5,6,6 -> 4
    expect(levelOf(t, "y")).toBe(4);
  });

  it("keeps items independent and counts answers", () => {
    const s = summarize(foldMastery([f("a", true), f("b", false), f("a", false)]));
    expect(s).toEqual({ a: { level: 2, n: 2, correct: 1 }, b: { level: 1, n: 1, correct: 0 } });
  });
});

describe("the fold is a monoid", () => {
  const random = rng(7);
  const ids = ["a", "b", "c", "d"];
  const randomFacts = (n: number) => Array.from({ length: n }, () => f(ids[Math.floor(random() * ids.length)], random() < 0.6));

  it("fold(xs ++ ys) == fold(xs) <> fold(ys) for random splits", () => {
    for (let trial = 0; trial < 200; trial++) {
      const xs = randomFacts(Math.floor(random() * 30));
      const cut = Math.floor(random() * (xs.length + 1));
      const whole = summarize(foldMastery(xs));
      const parts = summarize(combine(foldMastery(xs.slice(0, cut)), foldMastery(xs.slice(cut))));
      expect(parts).toEqual(whole);
    }
  });

  it("is associative, has an identity, and foldMap over single facts equals the fold", () => {
    for (let trial = 0; trial < 100; trial++) {
      const [a, b, c] = [randomFacts(5), randomFacts(5), randomFacts(5)].map(foldMastery);
      expect(summarize(combine(combine(a, b), c))).toEqual(summarize(combine(a, combine(b, c))));
      expect(summarize(combine(emptyMastery, a))).toEqual(summarize(a));
      expect(summarize(combine(a, emptyMastery))).toEqual(summarize(a));
      const xs = randomFacts(20);
      expect(summarize(xs.map(ofFact).reduce(combine, emptyMastery))).toEqual(summarize(foldMastery(xs)));
    }
  });

  it("is order-sensitive: the same answers in another order can end elsewhere", () => {
    expect(levelOf(foldMastery([f("x", true), f("x", false), f("x", false)]), "x")).toBe(1); // 4, 2, 1
    expect(levelOf(foldMastery([f("x", false), f("x", false), f("x", true)]), "x")).toBe(2); // 1, 1, 2
  });
});
