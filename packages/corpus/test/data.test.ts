// Checks the committed corpus data itself, so a hand edit can't ship a broken item.
import { strict as assert } from "node:assert";
import { describe, expect, it } from "vitest";
import { corpora, getItem } from "../src/index.js";
import { LEVELS } from "../src/types.js";

for (const [id, corpus] of Object.entries(corpora)) {
  const { manifest, vocab, grammar } = corpus;

  describe(`corpus ${id}`, () => {
    it("has unique, correctly prefixed ids", () => {
      const ids = [...vocab, ...grammar].map((i) => i.id);
      assert.equal(new Set(ids).size, ids.length);
      for (const i of vocab) assert.ok(i.id.startsWith(`${id}:vocab:`), i.id);
      for (const g of grammar) assert.match(g.id, new RegExp(`^${id}:gram:[a-z0-9-]+$`));
    });

    it("tags every item with a level the manifest declares", () => {
      for (const i of [...vocab, ...grammar]) assert.ok(manifest.levels.includes(i.level), `${i.id}: ${i.level}`);
      assert.deepEqual(manifest.levels, [...LEVELS]);
    });

    it("gives every grammar point a rule, an example, known skills and valid error tags", () => {
      for (const g of grammar) {
        assert.ok(g.title && g.rule && g.examples.length > 0, g.id);
        for (const e of g.examples) assert.ok(e.es && e.en, g.id);
        for (const s of g.skills) assert.ok(manifest.skills.includes(s), `${g.id}: skill ${s}`);
        assert.ok(g.skills.length > 0, g.id);
        for (const t of g.errorTags) {
          const [c, category, detail] = t.split(":");
          assert.ok(c === id && manifest.errorCategories.includes(category) && detail, `${g.id}: tag ${t}`);
        }
      }
    });

    it("only points prerequisites at existing items at the same or an earlier level", () => {
      for (const g of grammar) {
        for (const p of g.prerequisites) {
          const pre = getItem(p);
          assert.ok(pre, `${g.id}: unknown prerequisite ${p}`);
          assert.ok(LEVELS.indexOf(pre.level) <= LEVELS.indexOf(g.level), `${g.id}: ${p} is at ${pre.level}`);
        }
      }
    });
  });
}

describe("cardPrompt", () => {
  it("prompts every item in English, with an answer", async () => {
    const { cardPrompt, vocab, grammar } = await import("../src/index.js");
    for (const i of [...vocab, ...grammar]) {
      const p = cardPrompt(i.id)!;
      expect(p.prompt, i.id).toBeTruthy();
      expect(p.answer, i.id).toBeTruthy();
    }
    expect(cardPrompt("es:vocab:nope:noun")).toBeUndefined();
  });
});

