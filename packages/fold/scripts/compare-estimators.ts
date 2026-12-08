// Compare known-word estimators on simulated learners whose true vocabulary we know.
//
//   npx tsx packages/fold/scripts/compare-estimators.ts [runs]
//
// Every learner truly knows or doesn't know each of 8,000 words (the truth). The
// trainer tests some ranks, each word is answered 1-4 times, and an answer is right with
// probability 1 - slip if the word is known and `guess` if not. Estimators see what the
// app sees: rank, attempts, right answers, mastery level. Score: error against the true
// number of known words, and how often the 90% interval covers it.

import {
  anchoredEstimate, ACTIVE, bandEstimate, DEFAULT_PRIOR, fitLogistic, latentEstimate, levelPrior, logisticLearner, rng, sampleRanks,
  type AnsweredWord, type TestedWord,
} from "../src/index.js";

const TOTAL = 8000;
const RUNS = Number(process.argv[2] ?? 60);

const shapes: Record<string, (r: number) => number> = {
  smooth: logisticLearner(0, -1.5).pKnow,
  steep: logisticLearner(1, -3).pKnow,
  demoB1: logisticLearner(0.4, -1.6).pKnow,
  cognates: (r) => (r < 1000 ? 0.95 : r < 3000 ? 0.95 - (0.65 * (r - 1000)) / 2000 : 0.3),
  cliff: (r) => (r < 2500 ? 0.9 : 0.1),
  beginnerA1: logisticLearner(-1.8, -1.5).pKnow,
  advancedC1: logisticLearner(2.2, -1.5).pKnow,
};
// The placement level each learner would get (the band holding its 50% rank), for the
// "+hint" variants, and a level too high for "+wrong hint".
const CUTOFF = { A1: 375, A2: 1125, B1: 2250, B2: 4000, C1: 6500 }; // middle of each level's band
// [right level, one level too high], by each learner's true expected vocabulary.
const hint: Record<string, [number, number]> = {
  smooth: [CUTOFF.B1, CUTOFF.B2], steep: [CUTOFF.B2, CUTOFF.C1], demoB1: [CUTOFF.B2, CUTOFF.C1], cognates: [CUTOFF.B2, CUTOFF.C1],
  cliff: [CUTOFF.B1, CUTOFF.B2], beginnerA1: [CUTOFF.A2, CUTOFF.B1], advancedC1: [CUTOFF.C1, CUTOFF.C1],
};

const graders = { typical: { slip: 0.08, guess: 0.15 }, strict: { slip: 0.03, guess: 0.05 }, noisy: { slip: 0.15, guess: 0.3 } };

// The mastery rules, inlined so a level can be derived from a sequence of answers.
function levelAfter(answers: boolean[]): number {
  let l = 0;
  for (const right of answers) l = right ? (l === 0 ? ACTIVE : Math.min(l + 1, 6)) : Math.max(l - 2, 1);
  return l;
}

// --- Candidate estimators that aren't in src -------------------------------------------

const sigmoid = (z: number) => 1 / (1 + Math.exp(-z));

/** Fractional-label logistic: each tested word counts by its mastery level, not 0/1. */
const LEVEL_WEIGHT = [0, 0.05, 0.25, 0.5, 0.85, 0.95, 1];
function gradedEstimate(words: { rank: number; level: number }[]) {
  // Fit by duplicating each word as a weighted known and a weighted unknown observation.
  // fitLogistic takes 0/1 labels, so approximate fractional labels with 20 replicas.
  const reps: TestedWord[] = [];
  const R = 20;
  for (const w of words) {
    const k = Math.round(LEVEL_WEIGHT[w.level] * R);
    for (let j = 0; j < R; j++) reps.push({ rank: w.rank, known: j < k });
  }
  // Replicas multiply the evidence by R; scale the prior instead of the data to compensate.
  const fit = fitLogistic(reps, { total: TOTAL, prior: { a: { mean: 0, sd: 2.5 * Math.sqrt(R) }, b: { mean: -1.5, sd: Math.sqrt(R) } } });
  const tested = new Map(words.map((w) => [w.rank, LEVEL_WEIGHT[w.level]]));
  let known = 0;
  for (let r = 1; r <= TOTAL; r++) known += tested.get(r) ?? sigmoid(fit.a + fit.b * Math.log(r / fit.pivot));
  return { known, low: NaN, high: NaN };
}

/**
 * Isotonic (monotone non-increasing) regression with PAVA over geometric rank bins,
 * each bin shrunk toward 0.5 by one pseudo-observation. Untested bins take the value of
 * the nearest tested bin to their left (or right, at the head).
 */
function isotonicEstimate(words: TestedWord[]) {
  const edges = [0]; for (let e = 64; e < TOTAL; e *= 2) edges.push(e); edges.push(TOTAL);
  const nb = edges.length - 1, T = new Array(nb).fill(0), K = new Array(nb).fill(0);
  for (const w of words) { const i = edges.findIndex((e, j) => j > 0 && w.rank <= e) - 1; T[i]++; if (w.known) K[i]++; }
  type Block = { n: number; k: number; bins: number[] };
  const blocks: Block[] = [];
  for (let i = 0; i < nb; i++) {
    if (!T[i]) continue;
    blocks.push({ n: T[i] + 1, k: K[i] + 0.5, bins: [i] });
    while (blocks.length > 1) {
      const [p, q] = blocks.slice(-2);
      if (p.k / p.n >= q.k / q.n) break;
      blocks.splice(-2, 2, { n: p.n + q.n, k: p.k + q.k, bins: [...p.bins, ...q.bins] });
    }
  }
  const val = new Array<number | null>(nb).fill(null);
  for (const b of blocks) for (const i of b.bins) val[i] = b.k / b.n;
  for (let i = 0; i < nb; i++) if (val[i] === null) val[i] = i > 0 ? val[i - 1] : (val.find((v) => v !== null) ?? 0.5);
  const tested = new Map(words.map((w) => [w.rank, w.known ? 1 : 0]));
  let known = 0;
  for (let i = 0; i < nb; i++) for (let r = edges[i] + 1; r <= edges[i + 1]; r++) known += tested.get(r) ?? val[i]!;
  return { known, low: NaN, high: NaN };
}

// --- The experiment --------------------------------------------------------------------

type Row = { err: Record<string, number>; cover: Record<string, boolean> };
const METHODS = ["bands(VST)", "isotonic", "anchored", "graded", "latent(sd2.5)", "latent", "+hint", "+wronghint"] as const;

function runOne(seed: number, pKnow: (r: number) => number, hints: [number, number], n: number, how: "frequent" | "uniform", g: { slip: number; guess: number }, maxTries: number): Row {
  const random = rng(seed);
  const truth = Array.from({ length: TOTAL }, (_, i) => random() < pKnow(i + 1));
  const actual = truth.filter(Boolean).length;
  const ranks = sampleRanks(random, n, TOTAL, how);
  const answered: (AnsweredWord & { level: number })[] = ranks.map((rank) => {
    const k = truth[rank - 1], tries = 1 + Math.floor(random() * maxTries);
    const answers = Array.from({ length: tries }, () => random() < (k ? 1 - g.slip : g.guess));
    return { rank, attempts: tries, correct: answers.filter(Boolean).length, level: levelAfter(answers) };
  });
  const binary: TestedWord[] = answered.map((w) => ({ rank: w.rank, known: w.level >= ACTIVE }));
  const est: Record<string, { known: number; low: number; high: number }> = {
    "bands(VST)": bandEstimate(binary, { total: TOTAL })!,
    isotonic: isotonicEstimate(binary),
    anchored: anchoredEstimate(binary, { total: TOTAL })!,
    graded: gradedEstimate(answered),
    "latent(sd2.5)": latentEstimate(answered, { total: TOTAL, prior: DEFAULT_PRIOR })!,
    latent: latentEstimate(answered, { total: TOTAL })!,
    "+hint": latentEstimate(answered, { total: TOTAL, prior: levelPrior(hints[0], TOTAL, TOTAL / 4) })!,
    "+wronghint": latentEstimate(answered, { total: TOTAL, prior: levelPrior(hints[1], TOTAL, TOTAL / 4) })!,
  };
  const err: Record<string, number> = {}, cover: Record<string, boolean> = {};
  for (const m of METHODS) { err[m] = est[m].known - actual; cover[m] = est[m].low <= actual && actual <= est[m].high; }
  return { err, cover };
}

const scenarios: [string, (r: number) => number, number, "frequent" | "uniform", keyof typeof graders, number][] = [];
for (const [name, f] of Object.entries(shapes)) {
  for (const [n, how] of [[25, "frequent"], [60, "frequent"], [300, "frequent"], [300, "uniform"], [1000, "frequent"]] as const) scenarios.push([name, f, n, how, "typical", 4]);
}
for (const gname of ["strict", "noisy"] as const) for (const name of ["demoB1", "cognates"]) scenarios.push([name, shapes[name], 300, "frequent", gname, 4]);
for (const name of ["demoB1", "cliff"]) scenarios.push([name, shapes[name], 300, "frequent", "typical", 1]);

const totals: Record<string, { abs: number; sq: number; cover: number; covN: number; wins: number }> = Object.fromEntries(METHODS.map((m) => [m, { abs: 0, sq: 0, cover: 0, covN: 0, wins: 0 }]));
console.log(`MAE (mean |estimate - truth|, words) over ${RUNS} learners per row; [coverage of the 90% interval]`);
console.log(["scenario".padEnd(36), ...METHODS.map((m) => m.padStart(15))].join(""));
for (const [name, f, n, how, gname, tries] of scenarios) {
  const rows = Array.from({ length: RUNS }, (_, s) => runOne(1000 * s + n + name.length * 7 + tries, f, hint[name], n, how, graders[gname], tries));
  const cells: string[] = [];
  const maes: Record<string, number> = {};
  for (const m of METHODS) {
    const mae = rows.reduce((s, r) => s + Math.abs(r.err[m]), 0) / RUNS;
    const bias = rows.reduce((s, r) => s + r.err[m], 0) / RUNS;
    const cov = rows.filter((r) => r.cover[m]).length / RUNS;
    maes[m] = mae;
    totals[m].abs += mae; totals[m].sq += rows.reduce((s, r) => s + r.err[m] ** 2, 0) / RUNS;
    if (!Number.isNaN(rows[0].err[m]) && rows.some((r) => !Number.isNaN(r.cover[m] ? 1 : 0))) { totals[m].cover += cov; totals[m].covN++; }
    cells.push(`${Math.round(mae)}${bias >= 0 ? "+" : "-"}${String(Math.abs(Math.round(bias))).padEnd(4)}${m === "isotonic" || m === "graded" ? "" : `[${Math.round(cov * 100)}]`}`.padStart(15));
  }
  const best = METHODS.reduce((a, b) => (maes[a] <= maes[b] ? a : b)); totals[best].wins++;
  console.log([`${name} ${n} ${how} ${gname}${tries === 1 ? " 1try" : ""}`.padEnd(36), ...cells].join(""));
}
console.log("\nmean MAE across scenarios, RMSE-ish, wins, mean coverage");
for (const m of METHODS) {
  const t = totals[m];
  console.log(`${m.padEnd(15)} MAE ${Math.round(t.abs / scenarios.length).toString().padStart(4)}  RMS ${Math.round(Math.sqrt(t.sq / scenarios.length)).toString().padStart(4)}  wins ${t.wins}  coverage ${m === "isotonic" || m === "graded" ? "n/a" : Math.round((100 * t.cover) / t.covN) + "%"}`);
}
console.log("\ncells: MAE then mean signed error (bias); + means overestimates");
