// Cards from specs: instant word cards, the fake writer's templates, and the
// validation every written card passes before anyone sees it.
import { describe, expect, it } from "vitest";
import { conjugate, corpora, templateCard, TENSE_OF, validateCard, withArticle, wordCard, type Direction, type Length } from "../src/index.js";

const { vocab, grammar } = corpora.es;
const v = (id: string) => vocab.find((x) => x.id === id)!;

describe("wordCard", () => {
  it("asks English -> Spanish for the word, checked as recall", () => {
    expect(wordCard("es:vocab:casa:noun", "en-es")).toEqual({
      direction: "en-es", length: "word", prompt: "house", reference: "casa", hint: undefined,
      items: [{ itemId: "es:vocab:casa:noun", skill: "recall", expect: "casa" }],
    });
  });

  it("asks Spanish -> English with the article, checked as recognize, any gloss counts", () => {
    const c = wordCard("es:vocab:comer:verb", "es-en")!;
    expect(c).toMatchObject({ prompt: "comer", reference: "to eat", items: [{ skill: "recognize", expect: "eat" }] });
    expect(wordCard("es:vocab:casa:noun", "es-en")!.prompt).toBe("la casa");
  });

  it("uses el for feminine nouns with a stressed a", () => {
    expect(withArticle(v("es:vocab:agua:noun"))).toBe("el agua");
  });

  it("gives a grammar point its own example sentence", () => {
    const c = wordCard("es:gram:adjective-agreement", "en-es")!;
    expect(c).toMatchObject({ prompt: "the white houses", reference: "las casas blancas", items: [{ skill: "agreement" }] });
  });
});

describe("validateCard", () => {
  const spec = { direction: "en-es" as Direction, length: "sentence" as Length, targets: ["es:vocab:comer:verb", "es:gram:preterite-regular"] };
  const good = {
    direction: "en-es" as Direction, length: "sentence" as Length, prompt: "Yesterday I ate pasta.", reference: "Ayer comí pasta.",
    items: [
      { itemId: "es:vocab:comer:verb", skill: "recall", expect: "comi" },
      { itemId: "es:gram:preterite-regular", skill: "form", expect: "comi" },
    ],
  };

  it("accepts a card that tests every target with forms that are in the answer", () => {
    expect(validateCard(spec, good)).toBeNull();
  });

  it("rejects a missing target, a form not in the answer, a made-up item, a wrong skill or a wrong direction", () => {
    expect(validateCard(spec, { ...good, items: good.items.slice(0, 1) })).toMatch(/target es:gram:preterite-regular/);
    expect(validateCard(spec, { ...good, items: [{ ...good.items[0], expect: "comia" }, good.items[1]] })).toMatch(/isn't in the answer/);
    expect(validateCard(spec, { ...good, items: [...good.items, { itemId: "es:vocab:pasta-x:noun", skill: "recall", expect: "pasta" }] })).toMatch(/unknown item/);
    expect(validateCard(spec, { ...good, items: [{ ...good.items[0], skill: "recognize" }, good.items[1]] })).toMatch(/can't be tested/);
    expect(validateCard({ ...spec, direction: "es-en" }, good)).toMatch(/direction/);
    expect(validateCard(spec, { ...good, items: [{ ...good.items[0], expect: "Comí" }, good.items[1]] })).toMatch(/normalized/);
  });
});

describe("the fake writer's templates", () => {
  it("conjugates regular verbs and leaves irregular ones alone", () => {
    expect(conjugate("hablar", "preterite", 2)).toBe("habló");
    expect(conjugate("vivir", "imperfect", 3)).toBe("vivíamos");
    expect(conjugate("comer", "perfect", 0)).toBe("he comido");
    expect(conjugate("tener", "present", 0)).toBeUndefined();
  });

  it("writes a verb drill card from a person cue", () => {
    const c = templateCard({ direction: "en-es", length: "phrase", targets: ["es:vocab:hablar:verb", "es:gram:preterite-regular"] }, 2)!;
    expect(c).toMatchObject({ prompt: "she · to talk", reference: "habló", hint: "Past (preterite): regular verbs" });
  });

  it("only ever writes valid cards: 300 words x 3 lengths x 2 directions, and every drillable tense x 40 verbs", () => {
    const bad: string[] = [];
    const partner = grammar.find((g) => g.id === "es:gram:adjective-agreement")!.id;
    for (const w of vocab.slice(0, 300)) {
      for (const direction of ["en-es", "es-en"] as const) {
        for (const length of ["word", "phrase", "sentence"] as const) {
          const spec = { direction, length, targets: length === "sentence" ? [w.id, partner] : [w.id] };
          const card = templateCard(spec);
          const problem = card ? validateCard(length === "sentence" && card.length !== "sentence" ? { ...spec, targets: [w.id] } : spec, card) : "no card";
          if (problem) bad.push(`${w.id} ${direction} ${length}: ${problem}`);
        }
      }
    }
    const verbs = vocab.filter((x) => x.pos === "verb").slice(0, 40);
    for (const g of Object.keys(TENSE_OF)) {
      for (const [i, verb] of verbs.entries()) {
        for (const direction of ["en-es", "es-en"] as const) {
          const spec = { direction, length: "phrase" as Length, targets: [verb.id, g] };
          const card = templateCard(spec, i);
          const problem = card ? validateCard(spec, card) : "no card";
          if (problem) bad.push(`${verb.id} ${g} ${direction}: ${problem}`);
        }
      }
    }
    expect(bad.slice(0, 10)).toEqual([]);
  });
});
