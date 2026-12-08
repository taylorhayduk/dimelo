import { strict as assert } from "node:assert";
import { describe, it } from "vitest";
import { parseFrequencyCsv, parseWiktionaryData } from "../src/adapters/doozan.js";

const CSV = `count,spanish,pos,flags,usage
16811873,ser,v,,8013166:es|1052612:ser|1005240:fue
259609,bueno,adj,DUPLICATE,259609:bueno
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
pos: prop
  gloss: a surname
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
ignored
pos: n
  gloss: never parsed
`;

describe("doozan parseFrequencyCsv", () => {
  const rows = parseFrequencyCsv(CSV);

  it("reads counts, flags and forms, mapping POS to our names", () => {
    assert.deepEqual(rows[0], {
      count: 16811873,
      lemma: "ser",
      pos: "verb",
      flags: [],
      forms: [
        { count: 8013166, form: "es" },
        { count: 1052612, form: "ser" },
        { count: 1005240, form: "fue" },
      ],
    });
    assert.deepEqual(rows[1].flags, ["DUPLICATE"]);
  });

  it("drops POS tags we don't drill (none, prop)", () => assert.equal(rows.length, 2));

  it("rejects an unexpected header so a source change fails loudly", () => {
    assert.throws(() => parseFrequencyCsv("count,word\n1,a\n"), /header/);
  });
});

describe("doozan parseWiktionaryData", () => {
  const dict = parseWiktionaryData(DATA, new Set(["casa", "claro", "buena", "venir"]));

  it("keys entries by lemma/pos, skips unwanted lemmas and unmapped POS", () => {
    assert.deepEqual([...dict.keys()].sort(), ["buena/noun", "casa/noun", "claro/adjective", "claro/adverb", "venir/verb"]);
  });

  it("captures gender and senses but not synonyms", () => {
    const casa = dict.get("casa/noun")!;
    assert.equal(casa.gender, "f");
    assert.deepEqual(casa.senses, [{ gloss: "house", qualifiers: [] }]);
  });

  it("attaches qualifiers to their own sense, including nested _gloss senses", () => {
    assert.deepEqual(dict.get("buena/noun")!.senses[0].qualifiers, ["obsolete"]);
    assert.deepEqual(dict.get("venir/verb")!.senses[1], { gloss: "to come (move closer)", qualifiers: ["intransitive"] });
  });
});
