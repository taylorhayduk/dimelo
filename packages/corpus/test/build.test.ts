import { strict as assert } from "node:assert";
import { describe, it } from "vitest";
import { buildCorpus, serialize } from "../src/build.js";
import type { BuildConfig, Curation, DictEntry, FrequencyRow } from "../src/types.js";

const row = (lemma: string, pos: string, count: number, extra: Partial<FrequencyRow> = {}): FrequencyRow => ({
  lemma,
  pos,
  count,
  flags: [],
  forms: [{ form: lemma, count }],
  ...extra,
});
const entry = (lemma: string, pos: string, gloss: string, gender?: string): [string, DictEntry] => [
  `${lemma}/${pos}`,
  { lemma, pos, gender, senses: [{ gloss, qualifiers: [] }] },
];

const NO_CURATION: Curation = { exclude: {}, glossOverrides: {}, include: {} };
const CONFIG: BuildConfig = { size: 3, allowedPos: ["n", "v", "adj", "adv"], maxForms: 2, minFormShare: 0.01 };

const ROWS = [
  row("de", "prep", 9000),
  row("ser", "v", 8000, { forms: [{ form: "es", count: 5000 }, { form: "ser", count: 2000 }, { form: "fue", count: 990 }, { form: "sos", count: 10 }] }),
  row("estar", "v", 4000),
  row("padre", "n", 1000, { forms: [{ form: "madre", count: 500 }, { form: "padre", count: 400 }, { form: "padres", count: 100 }] }),
  row("bueno", "adj", 900, { flags: ["DUPLICATE"] }),
  row("casa", "n", 100),
];
const DICT = new Map([
  entry("de", "prep", "of"),
  entry("ser", "v", "to be"),
  entry("estar", "v", "to be"),
  entry("padre", "n", "father", "m"),
  entry("bueno", "adj", "good"),
  entry("casa", "n", "house", "f"),
]);

describe("buildCorpus", () => {
  it("keeps the most frequent allowed lemmas, in rank order", () => {
    const { items } = buildCorpus(ROWS, DICT, NO_CURATION, CONFIG);
    assert.deepEqual(items.map((i) => i.id), ["es:vocab:ser:verb", "es:vocab:estar:verb", "es:vocab:padre:noun"]);
    assert.deepEqual(items.map((i) => i.rank), [1, 2, 3]);
  });

  it("scales priority 1 to 100 by log frequency", () => {
    const { items } = buildCorpus(ROWS, DICT, NO_CURATION, CONFIG);
    assert.equal(items[0].priority, 100);
    assert.equal(items[2].priority, 1);
    assert.ok(items[1].priority > 1 && items[1].priority < 100);
  });

  it("marks items that share an English prompt", () => {
    const { items } = buildCorpus(ROWS, DICT, NO_CURATION, CONFIG);
    assert.deepEqual(items[0].ambiguousWith, ["es:vocab:estar:verb"]);
    assert.deepEqual(items[1].ambiguousWith, ["es:vocab:ser:verb"]);
    assert.deepEqual(items[2].ambiguousWith, []);
  });

  it("keeps common forms, drops rare ones and the lemma itself", () => {
    const { items } = buildCorpus(ROWS, DICT, NO_CURATION, CONFIG);
    assert.deepEqual(items[0].forms, ["es", "fue"]);
  });

  it("drops folded gender partners from noun forms", () => {
    const { items } = buildCorpus(ROWS, DICT, NO_CURATION, CONFIG);
    assert.deepEqual(items[2].forms, ["padres"]);
    assert.equal(items[2].gender, "m");
  });

  it("applies exclude, include and gloss overrides, and reports skips", () => {
    const curation: Curation = {
      exclude: { "estar/v": "test" },
      include: { "bueno/adj": "test" },
      glossOverrides: { "ser/v": { en: ["to be (essence)"], reason: "test" } },
    };
    const { items, skipped } = buildCorpus(ROWS, DICT, curation, CONFIG);
    assert.deepEqual(items.map((i) => i.lemma), ["ser", "padre", "bueno"]);
    assert.deepEqual(items[0].en, ["to be (essence)"]);
    assert.deepEqual(skipped, [{ key: "estar/v", reason: "curation: test" }]);
  });

  it("fails loudly when the sources cannot fill the corpus", () => {
    assert.throws(() => buildCorpus(ROWS, DICT, NO_CURATION, { ...CONFIG, size: 10 }), /Only found/);
  });

  it("is deterministic: same input, byte-identical output", () => {
    const a = serialize(buildCorpus(ROWS, DICT, NO_CURATION, CONFIG).items, { version: 1 });
    const b = serialize(buildCorpus([...ROWS].reverse(), DICT, NO_CURATION, CONFIG).items, { version: 1 });
    assert.equal(a, b);
  });
});
