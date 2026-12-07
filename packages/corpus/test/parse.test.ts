import { strict as assert } from "node:assert";
import { describe, it } from "vitest";
import { parseFrequencyCsv, parseWiktionaryData, pickEnglish, stripBrackets } from "../src/parse.js";

const CSV = `count,spanish,pos,flags,usage
16811873,ser,v,,8013166:es|1052612:ser|1005240:fue
12810585,a,none,NOUSAGE,12810585:a
`;

const DATA = `_____
casa
pos: n
  meta: {{es-noun|f|dim=casita}}
  g: f
  etymology: From Latin casa.
  gloss: house
    syn: (Peru, colloquial) jato
_____
claro
pos: adj
  g: m
  gloss: (of color) light, pale (not dark in hue)
  gloss: clear (easily understood)
pos: adv
  gloss: clearly
_____
buena
pos: n
  g: f
  gloss: inheritance
    q: obsolete
_____
venir
pos: v
  gloss: Senses relating to literal movement. [+de (from) or desde (from)]
    _gloss: to come (move closer)
      q: intransitive
_____
hablar
pos: v
  gloss: to talk; to speak; to communicate using words [+con (with), along with de]
_____
ignored
pos: n
  gloss: never parsed
`;

describe("parseFrequencyCsv", () => {
  it("reads counts, flags and forms in order", () => {
    const rows = parseFrequencyCsv(CSV);
    assert.equal(rows.length, 2);
    assert.deepEqual(rows[0], {
      count: 16811873,
      lemma: "ser",
      pos: "v",
      flags: [],
      forms: [
        { count: 8013166, form: "es" },
        { count: 1052612, form: "ser" },
        { count: 1005240, form: "fue" },
      ],
    });
    assert.deepEqual(rows[1].flags, ["NOUSAGE"]);
  });

  it("rejects an unexpected header so a source change fails loudly", () => {
    assert.throws(() => parseFrequencyCsv("count,word\n1,a\n"), /header/);
  });
});

describe("parseWiktionaryData", () => {
  const dict = parseWiktionaryData(DATA, new Set(["casa", "claro", "buena", "venir", "hablar"]));

  it("keys entries by lemma/pos and skips unwanted lemmas", () => {
    assert.deepEqual([...dict.keys()].sort(), ["buena/n", "casa/n", "claro/adj", "claro/adv", "hablar/v", "venir/v"]);
  });

  it("captures gender and senses but not synonyms", () => {
    const casa = dict.get("casa/n")!;
    assert.equal(casa.gender, "f");
    assert.deepEqual(casa.senses, [{ gloss: "house", qualifiers: [] }]);
  });

  it("attaches qualifiers to their own sense, including nested _gloss senses", () => {
    assert.deepEqual(dict.get("buena/n")!.senses[0].qualifiers, ["obsolete"]);
    assert.deepEqual(dict.get("venir/v")!.senses[1], { gloss: "to come (move closer)", qualifiers: ["intransitive"] });
  });
});

describe("pickEnglish", () => {
  const dict = parseWiktionaryData(DATA);

  it("uses the first plain sense", () => assert.deepEqual(pickEnglish(dict.get("casa/n")!), ["house"]));
  it("skips senses that open with a narrowing parenthesis", () =>
    assert.deepEqual(pickEnglish(dict.get("claro/adj")!), ["clear"]));
  it("returns nothing when every sense is obsolete", () => assert.deepEqual(pickEnglish(dict.get("buena/n")!), []));
  it("skips heading senses and uses the nested one", () => assert.deepEqual(pickEnglish(dict.get("venir/v")!), ["to come"]));
  it("splits synonyms and drops grammar notes", () =>
    assert.deepEqual(pickEnglish(dict.get("hablar/v")!), ["to talk", "to speak", "to communicate using words"]));
  it("respects max", () => assert.deepEqual(pickEnglish(dict.get("hablar/v")!, 1), ["to talk"]));
});

describe("stripBrackets", () => {
  it("removes nested parentheses and square-bracket notes", () =>
    assert.equal(stripBrackets("to hope [+direct object (for something)] (a lot)").trim(), "to hope"));
  it("removes an unbalanced trailing bracket", () => assert.equal(stripBrackets("to wait [+a que").trim(), "to wait"));
});
