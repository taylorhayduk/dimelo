// The progress view: fold the ledger, join it with the corpus in memory, estimate.
// Pure: facts and corpus in, plain JSON out. The web service calls this per request.

import { ACTIVE, foldMastery, levelOf, MASTERY, type FoldFact, type MasteryState } from "./mastery.js";
import { bandEstimate, latentEstimate, levelPrior, pKnown, type AnsweredWord, type TestedWord } from "./estimate.js";
import { grammarEstimate } from "./grammar.js";

export interface VocabEntry { id: string; rank: number; level: string }
export interface GrammarEntry { id: string; level: string }

export interface ProgressInput {
  vocab: readonly VocabEntry[];
  grammar: readonly GrammarEntry[];
  /** CEFR levels, lowest first. */
  levels: readonly string[];
  /** Cumulative highest rank per level, e.g. { A1: 750, ..., C1: 8000 }. */
  cutoffs: Readonly<Record<string, number>>;
  /**
   * A level the learner is believed to be at (the placement result). The vocab curve's
   * prior then expects 50% known at the top of that level's band, so a short placement
   * lands near its level with a wide range instead of extrapolating from a few words.
   */
  levelHint?: string | null;
}

export interface LevelBand {
  level: string;
  from: number;
  to: number;
  tested: number;
  /** Tested and active or better. */
  active: number;
  /** Tested words the answers say are more likely missed than known. */
  missed: number;
  /** Estimated known words in the band: tested ones by what their answers say, the rest from the curve. */
  estimated: number;
}

/**
 * Levels encoded one digit per item (0 = new ... 6 = mastered): vocab in rank order,
 * grammar in corpus order. 8,000 words fit in 8 KB of JSON.
 */
export function progressView(facts: Iterable<FoldFact>, input: ProgressInput) {
  return progressFromState(foldMastery(facts), input);
}

export function progressFromState(state: MasteryState, { vocab, grammar, levels, cutoffs, levelHint }: ProgressInput) {
  const words = [...vocab].sort((a, b) => a.rank - b.rank);
  const total = words.length;
  const wordLevels = words.map((w) => levelOf(state, w.id));
  const counts = MASTERY.map(() => 0);
  const tested: TestedWord[] = [];
  const answered: AnsweredWord[] = [];
  wordLevels.forEach((l, i) => {
    counts[l]++;
    if (l === 0) return;
    const s = state.get(words[i].id)!;
    tested.push({ rank: i + 1, known: l >= ACTIVE });
    answered.push({ rank: i + 1, attempts: s.n, correct: s.correct });
  });

  // Every answer on every tested word, right or wrong, at any level: see latentEstimate.
  // A placement level becomes the prior: about the middle of that level's band.
  const hintIdx = levelHint ? levels.indexOf(levelHint) : -1;
  const hintRank = hintIdx >= 0 ? cutoffs[levelHint!] : undefined;
  const hintTarget = hintRank ? (Math.min(hintRank, total) + (hintIdx > 0 ? cutoffs[levels[hintIdx - 1]] ?? 0 : 0)) / 2 : undefined;
  const estimate = latentEstimate(answered, { total, prior: hintTarget ? levelPrior(hintTarget, total) : undefined });
  // The original method (500-word bands, known = active or better), kept for comparison.
  const bands = bandEstimate(tested, { total });

  // P(known) per rank: what the answers say for tested words, the curve for the rest.
  const posterior = new Array<number>(total + 1).fill(-1);
  answered.forEach((w, i) => (posterior[w.rank] = estimate!.posterior[i]));
  const pRank = (rank: number) => (posterior[rank] >= 0 ? posterior[rank] : estimate ? pKnown(estimate.fit, rank) : 0);

  const cefr: LevelBand[] = [];
  let from = 1;
  for (const level of levels) {
    const to = Math.min(cutoffs[level] ?? total, total);
    const row: LevelBand = { level, from, to, tested: 0, active: 0, missed: 0, estimated: 0 };
    for (let r = from; r <= to; r++) {
      const l = wordLevels[r - 1];
      if (l > 0) { row.tested++; if (posterior[r] < 0.5) row.missed++; }
      if (l >= ACTIVE) row.active++;
      row.estimated += pRank(r);
    }
    cefr.push(row);
    from = to + 1;
  }

  // The vocabulary level is the band the estimate falls in: "about as many words as a B1 list".
  const vocabLevel = estimate ? (cefr.find((b) => estimate.known <= b.to)?.level ?? levels.at(-1) ?? null) : null;

  // The fitted curve with its 90% band, at log-spaced ranks, for drawing.
  const curve = estimate ? curvePoints(estimate.fit, total) : [];

  // Observed share known per rank bin (1-100, 101-250, 251-500, then every 500): the dots on the chart.
  const observed: { from: number; to: number; tested: number; known: number; missed: number }[] = [];
  if (estimate) {
    const edges = [0, 100, 250];
    for (let e = 500; e < total; e += 500) edges.push(e);
    edges.push(total);
    for (let k = 1; k < edges.length; k++) {
      if (edges[k] <= edges[k - 1]) continue;
      const bin = { from: edges[k - 1] + 1, to: Math.min(total, edges[k]), tested: 0, known: 0, missed: 0 };
      for (let r = bin.from; r <= bin.to; r++) if (posterior[r] >= 0) { bin.tested++; if (posterior[r] >= 0.5) bin.known++; else bin.missed++; }
      observed.push(bin);
    }
  }

  return {
    vocab: {
      total,
      levels: wordLevels.join(""),
      counts,
      tested: tested.length,
      estimate: estimate && {
        known: estimate.known, low: estimate.low, high: estimate.high, halfRank: estimate.halfRank,
        /** Tested words the answers say are known (P >= 0.5) and missed. */
        testedKnown: estimate.testedKnown, testedMissed: estimate.tested - estimate.testedKnown,
        slip: estimate.slip, guess: estimate.guess,
        fit: { a: estimate.fit.a, b: estimate.fit.b, pivot: estimate.fit.pivot },
        /** The level whose band set the curve's prior, if any (the placement result). */
        levelHint: hintRank ? levelHint : null,
      },
      bandEstimate: bands && { known: bands.known, low: bands.low, high: bands.high },
      /**
       * P(known) per rank as one digit (0-9, P rounded to tenths, 9 = 0.9 or more) for tested words,
       * "." for untested ones. Untested words follow the curve (estimate.fit).
       */
      posterior: estimate ? Array.from({ length: total }, (_, i) => (posterior[i + 1] < 0 ? "." : String(Math.min(9, Math.round(posterior[i + 1] * 10))))).join("") : "",
      level: vocabLevel,
      cefr,
      curve,
      observed,
    },
    grammar: {
      levels: grammar.map((g) => levelOf(state, g.id)).join(""),
      estimate: grammarEstimate(grammar, (id) => levelOf(state, id), levels),
    },
  };
}

/** P(known) along the curve with a 90% band from the fit's covariance: 48 log-spaced ranks plus every 250th. */
function curvePoints(fit: { a: number; b: number; pivot: number; cov: [[number, number], [number, number]] }, total: number) {
  const ranks = new Set<number>([1, total]);
  for (let k = 0; k <= 48; k++) ranks.add(Math.round(Math.exp((k / 48) * Math.log(total))));
  for (let r = 250; r < total; r += 250) ranks.add(r);
  const [[caa, cab], [, cbb]] = fit.cov;
  const sig = (z: number) => 1 / (1 + Math.exp(-z));
  return [...ranks].sort((x, y) => x - y).map((rank) => {
    const x = Math.log(rank / fit.pivot), z = fit.a + fit.b * x, sd = Math.sqrt(caa + 2 * x * cab + x * x * cbb);
    return { rank, p: sig(z), lo: sig(z - 1.6449 * sd), hi: sig(z + 1.6449 * sd) };
  });
}

export type ProgressView = ReturnType<typeof progressFromState>;
