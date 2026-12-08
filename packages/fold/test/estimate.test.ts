import { describe, expect, it } from "vitest";
import { ACTIVE, anchoredEstimate, bandEstimate, fitLogistic, latentEstimate, levelPrior, logisticEstimate, logisticLearner, pKnown, rng, sampleRanks, type AnsweredWord, type TestedWord } from "../src/index.js";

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

describe("latentEstimate (the default): every answer, right or wrong, at every level", () => {
  const w = (rank: number, correct: number, attempts: number): AnsweredWord => ({ rank, correct, attempts });

  it("returns null with nothing tested and rejects impossible answers", () => {
    expect(latentEstimate([], { total: TOTAL })).toBeNull();
    expect(() => latentEstimate([w(1, 3, 2)], { total: TOTAL })).toThrow(RangeError);
    expect(() => latentEstimate([w(1, 0, 0)], { total: TOTAL })).toThrow(RangeError);
    expect(() => latentEstimate([w(9000, 1, 1)], { total: TOTAL })).toThrow(RangeError);
  });

  it("reads each tested word by its answers: more right answers, more sure", () => {
    const words = [w(10, 5, 5), w(800, 0, 3), w(1500, 1, 1), w(1600, 4, 4), w(3000, 1, 2)];
    const e = latentEstimate(words, { total: TOTAL })!;
    const [sure, missed, once, often, mixed] = e.posterior;
    expect(sure).toBeGreaterThan(0.95);
    expect(missed).toBeLessThan(0.2);
    expect(often).toBeGreaterThan(once);
    expect(mixed).toBeGreaterThan(0.05);
    expect(mixed).toBeLessThan(once);
    expect(e.testedKnown).toBe(3); // 1 of 2 right on a rare word reads as more likely a lucky guess
    expect(e.bands[1]).toMatchObject({ tested: 1, known: 0, missed: 1 });
  });

  it("counts misses: turning right answers into misses lowers the estimate", () => {
    const random = rng(5);
    const base = sampleRanks(random, 200, TOTAL, "frequent").map((rank) => w(rank, rank < 2000 ? 2 : 0, 2));
    const missy = base.map((x) => (x.correct === 2 && x.rank % 3 === 0 ? { ...x, correct: 0 } : x));
    expect(latentEstimate(missy, { total: TOTAL })!.known).toBeLessThan(latentEstimate(base, { total: TOTAL })!.known);
  });

  it("is deterministic, ignores input order and keeps the interval sane", () => {
    const random = rng(8), learner = logisticLearner(0.3, -1.6);
    const words = sampleRanks(random, 300, TOTAL, "frequent").map((rank) => {
      const k = random() < learner.pKnow(rank), t = 1 + Math.floor(random() * 3);
      let c = 0; for (let i = 0; i < t; i++) if (random() < (k ? 0.92 : 0.15)) c++;
      return w(rank, c, t);
    });
    const a = latentEstimate(words, { total: TOTAL })!, b = latentEstimate([...words].reverse(), { total: TOTAL })!;
    expect(b.known).toBeCloseTo(a.known, 6);
    expect(a.low).toBeLessThan(a.known);
    expect(a.known).toBeLessThan(a.high);
    expect(a.bands.reduce((s, x) => s + x.tested, 0)).toBe(300);
  });

  it("learns the answer noise from repeated answers", () => {
    const random = rng(13), learner = logisticLearner(0, -1.5);
    const words = sampleRanks(random, 2000, TOTAL, "uniform").map((rank) => {
      const k = random() < learner.pKnow(rank);
      let c = 0; for (let i = 0; i < 4; i++) if (random() < (k ? 0.9 : 0.2)) c++;
      return w(rank, c, 4);
    });
    const e = latentEstimate(words, { total: TOTAL })!;
    expect(e.slip).toBeCloseTo(0.1, 1);
    expect(e.guess).toBeCloseTo(0.2, 1);
    expect(e.fit.b).toBeCloseTo(-1.5, 0);
  });

  // The comparison behind the switch (docs/journey.md; the full table comes from
  // scripts/compare-estimators.ts). Answers are noisy: a known word is answered right 92%
  // of the time, an unknown one 15%. The binary estimators see "active or better".
  it("beats the binary estimators on noisy answers: lower error, little bias, honest interval", () => {
    const shapes = [logisticLearner(0, -1.5).pKnow, logisticLearner(0.4, -1.6).pKnow, (r: number) => (r < 2500 ? 0.9 : 0.1)];
    const err = { latent: 0, anchored: 0 }, bias = { latent: 0, anchored: 0 };
    let covered = 0, runs = 0;
    for (const [si, pKnow] of shapes.entries()) {
      for (const tries of [1, 4]) {
        for (let seed = 0; seed < 15; seed++) {
          const random = rng(seed * 101 + si * 7 + tries);
          const truth = Array.from({ length: TOTAL }, (_, i) => random() < pKnow(i + 1));
          const actual = truth.filter(Boolean).length;
          const answered: (AnsweredWord & { level: number })[] = sampleRanks(random, 300, TOTAL, "frequent").map((rank) => {
            const t = 1 + Math.floor(random() * tries);
            let level = 0, c = 0;
            for (let i = 0; i < t; i++) {
              const right = random() < (truth[rank - 1] ? 0.92 : 0.15);
              if (right) c++;
              level = right ? (level === 0 ? ACTIVE : Math.min(level + 1, 6)) : Math.max(level - 2, 1);
            }
            return { rank, attempts: t, correct: c, level };
          });
          const lt = latentEstimate(answered, { total: TOTAL })!;
          const an = anchoredEstimate(answered.map((x) => ({ rank: x.rank, known: x.level >= ACTIVE })), { total: TOTAL })!;
          err.latent += Math.abs(lt.known - actual); err.anchored += Math.abs(an.known - actual);
          bias.latent += lt.known - actual; bias.anchored += an.known - actual;
          if (lt.low <= actual && actual <= lt.high) covered++;
          runs++;
        }
      }
    }
    expect(err.latent).toBeLessThan(0.9 * err.anchored);
    expect(Math.abs(bias.latent)).toBeLessThan(0.5 * Math.abs(bias.anchored));
    expect(covered / runs).toBeGreaterThanOrEqual(0.8);
  });
});

describe("levelPrior: a placement level as the curve's prior", () => {
  const curveSum = (a: number, b: number) => { let n = 0; for (let r = 1; r <= TOTAL; r++) n += 1 / (1 + Math.exp(-(a + b * Math.log(r / 2000)))); return n; };

  it("centres the prior curve on the target vocabulary", () => {
    for (const target of [375, 2250, 6500]) {
      const p = levelPrior(target, TOTAL);
      expect(curveSum(p.a.mean, p.b.mean)).toBeCloseTo(target, -1);
    }
  });

  it("keeps a short, all-right sample of common words near the level, with a wide range", () => {
    const words = [30, 80, 150, 300, 450, 700, 900, 1200, 1500, 1800, 2100, 2300].map((rank) => ({ rank, attempts: 1, correct: 1 }));
    const loose = latentEstimate(words, { total: TOTAL })!;
    const b1 = latentEstimate(words, { total: TOTAL, prior: levelPrior(2250, TOTAL) })!;
    expect(b1.known).toBeLessThan(loose.known);
    expect(b1.known).toBeGreaterThan(1500);
    expect(b1.known).toBeLessThan(3600);
    expect(b1.high - b1.low).toBeGreaterThan(1500);
  });

  it("gives way to plenty of answers: a wrong level stops mattering", () => {
    const random = rng(21), learner = logisticLearner(2.2, -1.5); // truly about 6,100 words
    const words = sampleRanks(random, 1000, TOTAL, "frequent").map((rank) => {
      const k = random() < learner.pKnow(rank);
      let c = 0; for (let i = 0; i < 2; i++) if (random() < (k ? 0.92 : 0.15)) c++;
      return { rank, attempts: 2, correct: c };
    });
    const free = latentEstimate(words, { total: TOTAL })!;
    const wrong = latentEstimate(words, { total: TOTAL, prior: levelPrior(1125, TOTAL) })!; // told A2
    expect(Math.abs(wrong.known - free.known)).toBeLessThan(400);
    expect(wrong.known).toBeGreaterThan(5000);
  });
});
