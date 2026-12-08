import { describe, expect, it } from "vitest";
import { anchoredEstimate, bandEstimate, fitLogistic, logisticEstimate, logisticLearner, pKnown, rng, sampleRanks, type TestedWord } from "../src/index.js";

const TOTAL = 8000;

describe("logisticEstimate", () => {
  it("returns null with nothing tested", () => {
    expect(logisticEstimate([], { total: TOTAL })).toBeNull();
    expect(bandEstimate([], { total: TOTAL })).toBeNull();
  });

  it("stays finite when every tested word is known (no separation blow-up)", () => {
    const words = Array.from({ length: 40 }, (_, i) => ({ rank: i + 1, known: true }));
    const e = logisticEstimate(words, { total: TOTAL })!;
    expect(Number.isFinite(e.known)).toBe(true);
    expect(e.known).toBeGreaterThan(40);
    expect(e.known).toBeLessThan(TOTAL);
    expect(e.low).toBeGreaterThanOrEqual(40);
  });

  it("counts tested words exactly and keeps the interval inside what's possible", () => {
    const words: TestedWord[] = [{ rank: 1, known: true }, { rank: 2, known: false }, { rank: 3, known: true }];
    const e = logisticEstimate(words, { total: 10 })!;
    expect(e.testedKnown).toBe(2);
    expect(e.low).toBeGreaterThanOrEqual(2);
    expect(e.high).toBeLessThanOrEqual(9); // rank 2 is known-unknown
    expect(e.low).toBeLessThanOrEqual(e.known);
    expect(e.known).toBeLessThanOrEqual(e.high);
  });

  it("is deterministic and ignores input order", () => {
    const words = sampleRanks(rng(1), 200, TOTAL, "uniform").map((rank) => ({ rank, known: rank < 2500 }));
    const a = logisticEstimate(words, { total: TOTAL })!;
    const b = logisticEstimate([...words].reverse(), { total: TOTAL })!;
    expect(b.known).toBeCloseTo(a.known, 9);
    expect(b.low).toBeCloseTo(a.low, 9);
  });

  it("recovers a known curve from plenty of data", () => {
    const random = rng(3), learner = logisticLearner(0.5, -2);
    const words = sampleRanks(random, 3000, TOTAL, "uniform").map((rank) => ({ rank, known: random() < learner.pKnow(rank) }));
    const fit = fitLogistic(words, { total: TOTAL });
    expect(fit.a).toBeCloseTo(0.5, 0);
    expect(fit.b).toBeCloseTo(-2, 0);
    expect(pKnown(fit, 2000)).toBeCloseTo(learner.pKnow(2000), 1);
  });

  it("rejects ranks outside the corpus and duplicates", () => {
    expect(() => logisticEstimate([{ rank: 0, known: true }], { total: TOTAL })).toThrow(RangeError);
    expect(() => logisticEstimate([{ rank: 5, known: true }, { rank: 5, known: false }], { total: TOTAL })).toThrow(RangeError);
  });
});

describe("bandEstimate (the original method)", () => {
  it("applies each band's smoothed share to the whole band", () => {
    // Band 1 all known, nothing else tested: neighbours inherit 80% of the nearest band's share.
    const words = Array.from({ length: 50 }, (_, i) => ({ rank: i * 10 + 1, known: true }));
    const e = bandEstimate(words, { total: 1500 })!;
    expect(e.bands.map((b) => b.tested)).toEqual([50, 0, 0]);
    expect(e.bands[0].share).toBe(1);
    expect(e.bands[1].share).toBe(1); // neighbour mean of raw shares = 1
    expect(e.bands[2].share).toBeCloseTo(0.8, 9);
    expect(e.known).toBeCloseTo(500 + 500 + 400, 9);
  });
});

// The comparison behind the choice in docs/journey.md: simulated learners whose true
// knowledge we know, tested the way the trainer tests (common words first) and at random.
// Two learners follow the curve's own shape; two don't (a cognate plateau, a sharp cliff).
describe("anchored estimate on simulated learners", () => {
  const shapes: Record<string, (r: number) => number> = {
    smooth: logisticLearner(0, -1.5).pKnow,
    steep: logisticLearner(1, -3).pKnow,
    cognates: (r) => (r < 1000 ? 0.95 : r < 3000 ? 0.95 - (0.65 * (r - 1000)) / 2000 : 0.3),
    cliff: (r) => (r < 2500 ? 0.9 : 0.1),
  };

  for (const [name, pKnow] of Object.entries(shapes)) {
    for (const [how, n] of [["frequent", 60], ["frequent", 300], ["uniform", 300]] as const) {
      it(`${name} learner, ${n} words, ${how} sampling: near the best point estimate, honest interval`, () => {
        const runs = Array.from({ length: 40 }, (_, seed) => {
          const random = rng(seed * 31 + n);
          const truth = Array.from({ length: TOTAL }, (_, i) => random() < pKnow(i + 1));
          const actual = truth.filter(Boolean).length;
          const words = sampleRanks(random, n, TOTAL, how).map((rank) => ({ rank, known: truth[rank - 1] }));
          const an = anchoredEstimate(words, { total: TOTAL })!;
          return {
            an: Math.abs(an.known - actual),
            lg: Math.abs(logisticEstimate(words, { total: TOTAL })!.known - actual),
            bd: Math.abs(bandEstimate(words, { total: TOTAL })!.known - actual),
            covered: an.low <= actual && actual <= an.high,
          };
        });
        const mae = (k: "an" | "lg" | "bd") => runs.reduce((s, r) => s + r[k], 0) / runs.length;
        expect(mae("an")).toBeLessThanOrEqual(1.1 * Math.min(mae("lg"), mae("bd")));
        expect(runs.filter((r) => r.covered).length / runs.length).toBeGreaterThanOrEqual(0.8);
      });
    }
  }
});
