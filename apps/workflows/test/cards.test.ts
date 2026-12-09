// The card writers: fake templates, and a model reply parsed and checked card by card.
import { describe, expect, it } from "vitest";
import { fakeCardWriter, parseCards, writeRequest, writeSchema, type WriteSpec } from "../src/providers/index.js";
import { gradeRequest } from "../src/providers/prompt.js";
import { fakeGrader } from "../src/providers/index.js";

const specs: WriteSpec[] = [
  { position: 0, direction: "en-es", length: "sentence", targets: ["es:vocab:comer:verb", "es:gram:preterite-regular"] },
  { position: 1, direction: "es-en", length: "phrase", targets: ["es:vocab:casa:noun"] },
  { position: 2, direction: "en-es", length: "phrase", targets: ["es:vocab:hablar:verb", "es:gram:imperfect"] },
];

describe("parseCards", () => {
  it("keeps cards whose forms are in the answer and drops the rest", () => {
    const reply = JSON.stringify({ cards: [
      { position: 0, prompt: "Yesterday I ate at home.", answer: "Ayer comí en casa.", items: [{ itemId: "es:vocab:comer:verb", form: "comí" }, { itemId: "es:gram:preterite-regular", form: "comí" }] },
      { position: 1, prompt: "mi casa nueva", answer: "my new house", items: [{ itemId: "es:vocab:casa:noun", form: "house" }] },
      { position: 2, prompt: "she was talking", answer: "ella hablaba", items: [{ itemId: "es:vocab:hablar:verb", form: "habló" }, { itemId: "es:gram:imperfect", form: "hablaba" }] },
    ] });
    const [a, b, c] = parseCards(reply, specs);
    expect(a).toMatchObject({ reference: "Ayer comí en casa.", items: [{ skill: "recall", expect: "comi" }, { skill: "form", expect: "comi" }] });
    expect(b).toMatchObject({ direction: "es-en", items: [{ skill: "recognize", expect: "house" }] });
    expect(c).toBeNull(); // "habló" isn't in "ella hablaba"
  });

  it("returns null for a spec the reply skipped, and throws on a reply that isn't JSON", () => {
    expect(parseCards(JSON.stringify({ cards: [] }), specs)).toEqual([null, null, null]);
    expect(() => parseCards("Sure! Here are your cards", specs)).toThrow(/isn't JSON/);
  });

  it("tells the model about each target and limits itemIds to the targets", () => {
    const req = JSON.parse(writeRequest(specs, "B1"));
    expect(req.learnerLevel).toBe("B1");
    expect(req.specs[0].targets[1]).toMatchObject({ itemId: "es:gram:preterite-regular", grammar: expect.any(String) });
    const ids = writeSchema(specs).properties.cards.items.properties.items.items.properties.itemId.enum;
    expect(ids).toContain("es:vocab:casa:noun");
  });
});

describe("fakeCardWriter", () => {
  it("writes a valid card for every spec it has a template for", async () => {
    const cards = await fakeCardWriter().write(specs);
    expect(cards.every(Boolean)).toBe(true);
    expect(cards[2]).toMatchObject({ reference: "hablaba", items: [{ itemId: "es:vocab:hablar:verb" }, { itemId: "es:gram:imperfect" }] });
  });
});

describe("grading Spanish -> English", () => {
  it("shows the grader the Spanish as the prompt, and accepts another gloss", async () => {
    const card = { direction: "es-en" as const, prompt: "comer", reference: "to eat", items: [{ itemId: "es:vocab:comer:verb", skill: "recognize", expect: "eat", alternatives: ["dine"] }] };
    expect(JSON.parse(gradeRequest(card, "dine")).card).toMatchObject({ direction: "es-en", spanish: "comer" });
    expect((await fakeGrader().grade({ transcript: "to dine", card })).correct).toBe(true);
    expect((await fakeGrader().grade({ transcript: "to drink", card })).correct).toBe(false);
  });
});
