// The progress view: fold the ledger, join it with the corpus in memory, estimate.
// Pure: facts and corpus in, plain JSON out. The web service calls this per request.

import { ACTIVE, foldMastery, levelOf, MASTERY, type FoldFact, type MasteryState } from "./mastery.js";
import { anchoredEstimate, bandEstimate, pKnown, type TestedWord } from "./estimate.js";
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
}

export interface LevelBand {
  level: string;
  from: number;
  to: number;
  tested: number;
  /** Tested and active or better. */
  active: number;
  /** Estimated known words in the band: tested ones counted exactly, the rest from the curve. */
  estimated: number;
}

/**
 * Levels encoded one digit per item (0 = new ... 6 = mastered): vocab in rank order,
 * grammar in corpus order. 8,000 words fit in 8 KB of JSON.
 */
export function progressView(facts: Iterable<FoldFact>, input: ProgressInput) {
  return progressFromState(foldMastery(facts), input);
}

export function progressFromState(state: MasteryState, { vocab, grammar, levels, cutoffs }: ProgressInput) {
  const words = [...vocab].sort((a, b) => a.rank - b.rank);
  const total = words.length;
  const wordLevels = words.map((w) => levelOf(state, w.id));
  const counts = MASTERY.map(() => 0);
  const tested: TestedWord[] = [];
  wordLevels.forEach((l, i) => {
    counts[l]++;
    if (l > 0) tested.push({ rank: i + 1, known: l >= ACTIVE });
  });

  const estimate = anchoredEstimate(tested, { total });
  const bands = bandEstimate(tested, { total });

  // Expected known words per CEFR band: tested words exactly, untested ones at their 500-band's share.
  const share = (rank: number) => estimate?.bands[Math.floor((rank - 1) / 500)].share ?? 0;
  const p = (rank: number, l: number) => (l > 0 ? (l >= ACTIVE ? 1 : 0) : share(rank));
  const cefr: LevelBand[] = [];
  let from = 1;
  for (const level of levels) {
    const to = Math.min(cutoffs[level] ?? total, total);
    const row: LevelBand = { level, from, to, tested: 0, active: 0, estimated: 0 };
    for (let r = from; r <= to; r++) {
      const l = wordLevels[r - 1];
      if (l > 0) row.tested++;
      if (l >= ACTIVE) row.active++;
      row.estimated += p(r, l);
    }
    cefr.push(row);
    from = to + 1;
  }

  // The vocabulary level is the band the estimate falls in: "about as many words as a B1 list".
  const vocabLevel = estimate ? (cefr.find((b) => estimate.known <= b.to)?.level ?? levels.at(-1) ?? null) : null;

  // The fitted curve at a few ranks, for drawing.
  const curve = estimate
    ? [1, 50, 100, 250, 500, 750, 1000, 1500, 2000, 2500, 3000, 4000, 5000, 6000, 7000, 8000]
        .filter((r) => r <= total)
        .map((rank) => ({ rank, p: pKnown(estimate.fit, rank) }))
    : [];

  return {
    vocab: {
      total,
      levels: wordLevels.join(""),
      counts,
      tested: tested.length,
      estimate: estimate && {
        known: estimate.known, low: estimate.low, high: estimate.high, halfRank: estimate.halfRank,
        fit: { a: estimate.fit.a, b: estimate.fit.b, pivot: estimate.fit.pivot },
      },
      bandEstimate: bands && { known: bands.known, low: bands.low, high: bands.high },
      /** Share used for untested words in each 500-rank band, and the curve's own value there. */
      bands: estimate?.bands.map(({ from, to, tested, known, share, curve }) => ({ from, to, tested, known, share, curve })) ?? [],
      level: vocabLevel,
      cefr,
      curve,
    },
    grammar: {
      levels: grammar.map((g) => levelOf(state, g.id)).join(""),
      estimate: grammarEstimate(grammar, (id) => levelOf(state, id), levels),
    },
  };
}

export type ProgressView = ReturnType<typeof progressFromState>;
