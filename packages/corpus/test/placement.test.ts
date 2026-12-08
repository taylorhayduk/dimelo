// The placement sentences are hand-written, so check every tag against the corpus.
import { strict as assert } from "node:assert";
import { describe, it } from "vitest";
import { corpora, getItem, LEVELS, normalizeAnswer, PLACEMENT_MAX, placementPlan, SELF_LEVELS, validateFact } from "../src/index.js";

const set = corpora.es.placement!;

describe("placement sentences (es)", () => {
  it("climbs in level and has unique ids", () => {
    const ids = set.sentences.map((s) => s.id);
    assert.equal(new Set(ids).size, ids.length);
    const order = set.sentences.map((s) => LEVELS.indexOf(s.level));
    assert.deepEqual(order, [...order].sort((a, b) => a - b));
    for (const l of LEVELS) assert.ok(set.sentences.some((s) => s.level === l), `no ${l} sentence`);
    assert.ok(set.sentences.length <= PLACEMENT_MAX);
  });

  it("tags only real items, with skills they have, and both vocab and grammar in each sentence", () => {
    for (const s of set.sentences) {
      assert.ok(s.items.some((c) => c.itemId.includes(":vocab:")), `${s.id}: no vocab`);
      assert.ok(s.items.some((c) => c.itemId.includes(":gram:")), `${s.id}: no grammar`);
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

  it("describes every self-rated level", () => {
    for (const l of SELF_LEVELS) assert.ok(set.levels[l], l);
  });
});

describe("placementPlan", () => {
  it("starts one level below the self-rating and climbs to the end", () => {
    assert.equal(placementPlan("A1")[0].level, "A1");
    assert.equal(placementPlan("A2")[0].level, "A1");
    assert.equal(placementPlan("B2")[0].level, "B1");
    assert.equal(placementPlan("C2")[0].level, "B2");
    assert.equal(placementPlan("B1").at(-1)!.id, set.sentences.at(-1)!.id);
  });
});

describe("normalizeAnswer", () => {
  it("drops accents, case and punctuation", () => {
    assert.equal(normalizeAnswer("¿Llámame, ¡ya!   Mañana?"), "llamame ya manana");
  });
});
