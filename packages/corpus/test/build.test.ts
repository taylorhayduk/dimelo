import { strict as assert } from "node:assert";
import { describe, it } from "vitest";
import { buildVocab, levelOf, serialize, targetSize } from "../src/build.js";
import type { Curation, DictEntry, LemmaRow, PartOfSpeech, VocabBuild } from "../src/types.js";

const row = (lemma: string, pos: PartOfSpeech, count: number, extra: Partial<LemmaRow> = {}): LemmaRow => ({
  lemma,
  pos,
  count,
  flags: [],
  forms: [{ form: lemma, count }],
  ...extra,
});
const entry = (lemma: string, pos: PartOfSpeech, gloss: string, gender?: string): [string, DictEntry] => [
  `${lemma}/${pos}`,
  { lemma, pos, gender, senses: [{ gloss, qualifiers: [] }] },
];

const NO_CURATION: Curation = { exclude: {}, glossOverrides: {}, include: {} };
const ES = { id: "es", language: "es" };
const BUILD: VocabBuild = {
  adapter: "doozan",
  sources: {},
  levels: { A1: 1, A2: 2, B1: 2, B2: 3, C1: 3 },
  allowedPos: ["noun", "verb", "adjective", "adverb"],
  maxForms: 2,
  minFormShare: 0.01,
  skipFlags: ["NOUSAGE"],
};

const ROWS = [
  row("de", "preposition", 9000),
  row("ser", "verb", 8000, { forms: [{ form: "es", count: 5000 }, { form: "ser", count: 2000 }, { form: "fue", count: 990 }, { form: "sos", count: 10 }] }),
  row("estar", "verb", 4000),
  row("padre", "noun", 1000, { forms: [{ form: "madre", count: 500 }, { form: "padre", count: 400 }, { form: "padres", count: 100 }] }),
  row("bueno", "adjective", 900, { flags: ["NOUSAGE"] }),
  row("casa", "noun", 100),
];
const DICT = new Map([
  entry("de", "preposition", "of"),
  entry("ser", "verb", "to be"),
  entry("estar", "verb", "to be"),
  entry("padre", "noun", "father", "m"),
  entry("bueno", "adjective", "good"),
  entry("casa", "noun", "house", "f"),
]);
const build = (rows = ROWS, curation = NO_CURATION, cfg = BUILD) => buildVocab(rows, DICT, curation, ES, cfg);

describe("levels", () => {
  it("sizes the corpus by its top level", () => assert.equal(targetSize(BUILD.levels), 3));
  it("maps ranks onto cumulative bands", () => {
    assert.equal(levelOf(1, BUILD.levels), "A1");
    assert.equal(levelOf(2, BUILD.levels), "A2");
    assert.equal(levelOf(3, BUILD.levels), "B2");
    assert.throws(() => levelOf(4, BUILD.levels), /beyond/);
  });
});

describe("buildVocab", () => {
  it("keeps the most frequent allowed lemmas, in rank order, with corpus-prefixed ids and levels", () => {
    const { items } = build();
    assert.deepEqual(items.map((i) => i.id), ["es:vocab:ser:verb", "es:vocab:estar:verb", "es:vocab:padre:noun"]);
    assert.deepEqual(items.map((i) => i.rank), [1, 2, 3]);
    assert.deepEqual(items.map((i) => i.level), ["A1", "A2", "B2"]);
  });

  it("scales priority 1 to 100 by log frequency", () => {
    const { items } = build();
    assert.equal(items[0].priority, 100);
    assert.equal(items[2].priority, 1);
    assert.ok(items[1].priority > 1 && items[1].priority < 100);
  });

  it("marks items that share an English prompt", () => {
    const { items } = build();
    assert.deepEqual(items[0].ambiguousWith, ["es:vocab:estar:verb"]);
    assert.deepEqual(items[2].ambiguousWith, []);
  });

  it("keeps common forms, drops rare ones, the lemma itself and folded gender partners", () => {
    const { items } = build();
    assert.deepEqual(items[0].forms, ["es", "fue"]);
    assert.deepEqual(items[2].forms, ["padres"]);
    assert.equal(items[2].gender, "m");
  });

  it("skips only the flags the manifest names", () => {
    const four = { ...BUILD, levels: { ...BUILD.levels, C1: 4 } };
    assert.ok(build(ROWS, NO_CURATION, { ...four, skipFlags: [] }).items.some((i) => i.lemma === "bueno"));
    assert.deepEqual(build(ROWS, NO_CURATION, four).skipped, [{ key: "bueno/adjective", reason: "flagged NOUSAGE" }]);
  });

  it("applies exclude, include and gloss overrides, and reports skips", () => {
    const curation: Curation = {
      exclude: { "estar/verb": "test" },
      include: { "bueno/adjective": "test" },
      glossOverrides: { "ser/verb": { en: ["to be (identity)"], reason: "test" } },
    };
    const { items, skipped } = build(ROWS, curation);
    assert.deepEqual(items.map((i) => i.lemma), ["ser", "padre", "bueno"]);
    assert.deepEqual(items[0].en, ["to be (identity)"]);
    assert.deepEqual(skipped, [{ key: "estar/verb", reason: "curation: test" }]);
  });

  it("carries romanization, vowelled form and root when the dictionary has them", () => {
    const dict = new Map<string, DictEntry>([["كتب/verb", { lemma: "كتب", pos: "verb", senses: [{ gloss: "to write", qualifiers: [] }], canonical: "كَتَبَ", romanization: "kataba", root: "ك-ت-ب" }]]);
    const { items } = buildVocab([row("كتب", "verb", 5)], dict, NO_CURATION, { id: "ar", language: "ar" }, { ...BUILD, levels: { A1: 1, A2: 1, B1: 1, B2: 1, C1: 1 } });
    assert.equal(items[0].id, "ar:vocab:كتب:verb");
    assert.equal(items[0].canonical, "كَتَبَ");
    assert.equal(items[0].romanization, "kataba");
    assert.equal(items[0].root, "ك-ت-ب");
  });

  it("fails loudly when the sources cannot fill the corpus", () => {
    assert.throws(() => build(ROWS, NO_CURATION, { ...BUILD, levels: { ...BUILD.levels, C1: 10 } }), /Only found/);
  });

  it("is deterministic and writes one item per line", () => {
    const a = serialize(build().items, { version: 1 });
    const b = serialize(build([...ROWS].reverse()).items, { version: 1 });
    assert.equal(a, b);
    const parsed = JSON.parse(a);
    assert.equal(parsed.count, 3);
    assert.equal(a.split("\n").filter((l) => l.includes('"id":"es:vocab:')).length, 3);
  });
});
