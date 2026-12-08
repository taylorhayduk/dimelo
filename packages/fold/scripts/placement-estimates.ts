// What the vocab estimate says right after a placement, with and without the placement
// level as its prior. Fake learners: right on every item in steps at or below their
// level, wrong above it; plus a B1 learner part-way through, everything graded so far
// right, the rest still pending.
//
//   npx tsx packages/fold/scripts/placement-estimates.ts

import { corpora, LEVELS, placementPlan } from "@dimelo/corpus";
import { progressView, type FoldFact } from "../src/index.js";

const es = corpora.es;
const input = { vocab: es.vocab, grammar: es.grammar, levels: LEVELS, cutoffs: es.manifest.build!.vocab!.levels };
const show = (facts: FoldFact[], levelHint?: string) => {
  const v = progressView(facts, { ...input, levelHint }).vocab, e = v.estimate!;
  return `${Math.round(e.known)} (${Math.round(e.low)}-${Math.round(e.high)}) ${v.level}`;
};

for (const self of LEVELS) {
  const facts = placementPlan().flatMap((s) => s.items.map((it) => ({ itemId: it.itemId, correct: LEVELS.indexOf(s.level) <= LEVELS.indexOf(self) })));
  console.log(`${self} learner, full placement: no prior ${show(facts)} | ${self} prior ${show(facts, self)}`);
}
const plan = placementPlan().filter((s) => LEVELS.indexOf(s.level) <= LEVELS.indexOf("B1"));
for (const k of [6, 9, 11]) {
  const facts = plan.slice(0, k).flatMap((s) => s.items.map((it) => ({ itemId: it.itemId, correct: true })));
  const words = new Set(facts.filter((f) => f.itemId.includes(":vocab:")).map((f) => f.itemId)).size;
  console.log(`B1 learner, ${k} steps graded, ${words} words all right: no prior ${show(facts)} | B1 prior ${show(facts, "B1")}`);
}
