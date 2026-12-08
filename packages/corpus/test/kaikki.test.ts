import { strict as assert } from "node:assert";
import { describe, it } from "vitest";
import { foldToLemmas, folder, parseFrequencyWords, parseKaikki } from "../src/adapters/kaikki.js";

// Trimmed Wiktextract lines in kaikki.org's format, one per language we care about.
const line = (o: object) => JSON.stringify(o);
const SPANISH = [
  line({ word: "casa", pos: "noun", senses: [{ glosses: ["house"], tags: ["feminine"] }], forms: [{ form: "casas", tags: ["plural"] }] }),
  line({ word: "casa", pos: "verb", senses: [{ glosses: ["inflection of casar"], form_of: [{ word: "casar" }] }] }),
  line({ word: "casar", pos: "verb", senses: [{ glosses: ["to marry"] }] }),
  line({ word: "ser", pos: "verb", senses: [{ glosses: ["to be"] }] }),
  line({ word: "ir", pos: "verb", senses: [{ glosses: ["to go"] }] }),
  line({ word: "fue", pos: "verb", senses: [{ glosses: ["inflection of ser"], form_of: [{ word: "ser" }] }, { glosses: ["inflection of ir"], form_of: [{ word: "ir" }] }] }),
  line({ word: "Madrid", pos: "name", senses: [{ glosses: ["Madrid"] }] }),
].join("\n");

const MANDARIN = [
  line({ word: "书", pos: "noun", senses: [{ glosses: ["book"] }], sounds: [{ zh_pron: "shū", tags: ["Mandarin", "Pinyin"] }] }),
  line({ word: "本", pos: "classifier", senses: [{ glosses: ["Classifier for books"] }], sounds: [{ zh_pron: "běn", tags: ["Mandarin", "Pinyin"] }] }),
].join("\n");

const ARABIC = [
  line({
    word: "كتب",
    pos: "verb",
    senses: [{ glosses: ["to write"] }],
    forms: [{ form: "كَتَبَ", tags: ["canonical"] }, { form: "kataba", tags: ["romanization"] }, { form: "يَكْتُبُ", tags: ["non-past"] }],
    etymology_templates: [{ name: "ar-root", args: { "1": "ك", "2": "ت", "3": "ب" } }],
  }),
].join("\n");

describe("parseFrequencyWords", () => {
  it("reads 'word count' lines", () =>
    assert.deepEqual(parseFrequencyWords("de 100\nla casa 3\n"), [
      { form: "de", count: 100 },
      { form: "la casa", count: 3 },
    ]));
});

describe("parseKaikki", () => {
  const es = parseKaikki(SPANISH);

  it("keeps lemma entries with our POS names and drops names", () =>
    assert.deepEqual([...es.dict.keys()].sort(), ["casa/noun", "casar/verb", "ir/verb", "ser/verb"]));

  it("indexes inflected forms and form-of links back to lemmas", () => {
    assert.deepEqual([...es.formOf.get("casas")!], ["casa/noun"]);
    assert.deepEqual([...es.formOf.get("fue")!].sort(), ["ir/verb", "ser/verb"]);
  });

  it("reads gender from sense tags", () => assert.equal(es.dict.get("casa/noun")!.gender, "f"));

  it("reads pinyin for Mandarin", () => {
    const zh = parseKaikki(MANDARIN);
    assert.equal(zh.dict.get("书/noun")!.romanization, "shū");
    assert.ok(zh.dict.has("本/classifier"));
  });

  it("reads vowelled form, romanization and root for Arabic", () => {
    const ar = parseKaikki(ARABIC, folder(true));
    const kataba = ar.dict.get("كتب/verb")!;
    assert.equal(kataba.canonical, "كَتَبَ");
    assert.equal(kataba.romanization, "kataba");
    assert.equal(kataba.root, "ك-ت-ب");
    // Vowelled forms fold to the bare spelling subtitles use.
    assert.deepEqual([...ar.formOf.get("يكتب")!], ["كتب/verb"]);
  });
});

describe("foldToLemmas", () => {
  const data = parseKaikki(SPANISH);
  const rows = foldToLemmas(parseFrequencyWords("fue 10\ncasa 6\ncasas 4\nMadrid 99\nxyz 5\n"), data);
  const byKey = new Map(rows.map((r) => [`${r.lemma}/${r.pos}`, r]));

  it("credits a form that is itself a lemma to that lemma, not to what it inflects", () => {
    assert.equal(byKey.get("casa/noun")!.count, 10);
    assert.equal(byKey.has("casar/verb"), false);
  });

  it("splits an ambiguous form evenly between its lemmas", () => {
    assert.equal(byKey.get("ser/verb")!.count, 5);
    assert.equal(byKey.get("ir/verb")!.count, 5);
  });

  it("lists forms most frequent first and drops unknown words", () => {
    assert.deepEqual(byKey.get("casa/noun")!.forms, [
      { form: "casa", count: 6 },
      { form: "casas", count: 4 },
    ]);
    assert.equal(rows.length, 3);
  });
});
