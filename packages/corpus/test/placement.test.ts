// The placement is hand-written, so check every tag against the corpus.
import { strict as assert } from "node:assert";
import { describe, it } from "vitest";
import { corpora, getItem, LEVELS, normalizeAnswer, PLACEMENT_MAX, placementPlan, validateFact } from "../src/index.js";

const set = corpora.es.placement!;
const STAGES = ["word", "phrase", "sentence"];

describe("placement (es)", () => {
  it("goes words -> phrases -> sentences, each stage climbing A1 to C1, with unique ids", () => {
    const ids = set.sentences.map((s) => s.id);
    assert.equal(new Set(ids).size, ids.length);
    const stages = set.sentences.map((s) => STAGES.indexOf(s.stage));
    assert.deepEqual(stages, [...stages].sort((a, b) => a - b));
    for (const stage of STAGES) {
      const order = set.sentences.filter((s) => s.stage === stage).map((s) => LEVELS.indexOf(s.level));
      assert.ok(order.length > 0, `no ${stage} steps`);
      assert.deepEqual(order, [...order].sort((a, b) => a - b), `${stage} steps must get harder`);
    }
    for (const l of LEVELS) assert.ok(set.sentences.some((s) => s.level === l), `no ${l} step`);
    assert.ok(set.sentences.length <= PLACEMENT_MAX);
  });

  it("tags only real items with skills they have; words test one word, phrases and sentences add grammar", () => {
    for (const s of set.sentences) {
      if (s.stage === "word") {
        assert.equal(s.items.length, 1, s.id);
        assert.match(s.items[0].itemId, /:vocab:/, s.id);
      } else {
        assert.ok(s.items.some((c) => c.itemId.includes(":vocab:")), `${s.id}: no vocab`);
        assert.ok(s.items.some((c) => c.itemId.includes(":gram:")), `${s.id}: no grammar`);
      }
      for (const c of s.items) {
        assert.equal(validateFact(c), null, `${s.id}: ${c.itemId}`);
        const item = getItem(c.itemId)!;
        if (item.type === "gram") assert.ok(item.skills.includes(c.skill), `${s.id}: ${c.itemId} has no skill ${c.skill}`);
      }
    }
  });

  it("finds every expect string in the reference answer", () => {
    for (const s of set.sentences) {
      for (const c of s.items) {
        assert.equal(c.expect, normalizeAnswer(c.expect), `${s.id}: expect must be normalized`);
        assert.ok(normalizeAnswer(s.es).includes(c.expect), `${s.id}: "${c.expect}" not in "${s.es}"`);
      }
    }
  });

  it("placementPlan shows every step in order, starting with an easy word", () => {
    const plan = placementPlan();
    assert.deepEqual(plan.map((s) => s.id), set.sentences.map((s) => s.id));
    assert.equal(plan[0].stage, "word");
    assert.equal(plan[0].level, "A1");
  });
});

describe("normalizeAnswer", () => {
  it("drops accents, case and punctuation", () => {
    assert.equal(normalizeAnswer("¿Llámame, ¡ya!   Mañana?"), "llamame ya manana");
  });
});
