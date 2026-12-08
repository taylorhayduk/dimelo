// Glue between the corpus (in code) and @dimelo/fold (pure). The fold never sees
// lemmas or glosses; the browser gets those once from /api/corpus/map and joins them
// to the level strings itself.
import { corpora, DEFAULT_CORPUS, LEVELS } from "@dimelo/corpus";
import { logisticLearner, progressView, rng, sampleRanks, simulateFacts, type FoldFact, type ProgressInput } from "@dimelo/fold";

const corpus = corpora[DEFAULT_CORPUS];
const byRank = [...corpus.vocab].sort((a, b) => a.rank - b.rank);

export const progressInput: ProgressInput = {
  vocab: corpus.vocab,
  grammar: corpus.grammar,
  levels: LEVELS,
  cutoffs: corpus.manifest.build?.vocab?.levels ?? {},
};

/** levelHint: the placement result, which anchors the vocab estimate while answers are few. */
export function progressFor(facts: Iterable<FoldFact>, levelHint?: string | null) {
  return { corpus: corpus.manifest.id, version: corpus.manifest.version, ...progressView(facts, { ...progressInput, levelHint }) };
}

/**
 * Everything the map needs that doesn't change per user. Vocab is indexed by rank - 1,
 * as [lemma, pos, english], so 8,000 words stay small. Levels come from cutoffs.
 */
export const corpusMap = {
  corpus: corpus.manifest.id,
  version: corpus.manifest.version,
  title: corpus.manifest.title,
  levels: LEVELS,
  cutoffs: progressInput.cutoffs,
  vocab: byRank.map((w) => [w.lemma, w.pos, w.en[0] ?? ""]),
  grammar: corpus.grammar.map((g) => ({
    id: g.id, level: g.level, title: g.title, rule: g.rule, example: g.examples[0] ?? null,
    prerequisites: g.prerequisites.filter((p) => p.includes(":gram:")),
  })),
};

/**
 * A made-up learner for the demo view and screenshots: about a B1 vocabulary, solid A1
 * grammar, patchy A2. Computed from a fixed seed on each request and never stored.
 */
export function demoFacts(): FoldFact[] {
  const random = rng(20261208);
  const learner = logisticLearner(0.4, -1.6);
  const words = sampleRanks(random, 450, byRank.length, "frequent").map((rank) => ({
    id: byRank[rank - 1].id, known: random() < learner.pKnow(rank),
  }));
  const share: Record<string, [tested: number, known: number]> = { A1: [0.9, 0.9], A2: [0.7, 0.72], B1: [0.4, 0.45], B2: [0.12, 0.25], C1: [0.04, 0.1] };
  const gram = corpus.grammar.filter((g) => random() < share[g.level][0]).map((g) => ({ id: g.id, known: random() < share[g.level][1] }));
  return simulateFacts(random, [...words, ...gram]);
}
