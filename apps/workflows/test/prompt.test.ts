// The shared grading contract: what models are asked, and how replies become facts.
import { describe, it, expect } from "vitest";
import { getPlacementSentence, validateFact } from "@dimelo/corpus";
import type { AttemptCard } from "@dimelo/db";
import { GraderOutputError, gradeRequest, gradeSchema, parseFeatures, parseGrade, TRANSCRIBE_INSTRUCTIONS } from "../src/providers/prompt.js";

const s = getPlacementSentence("es:placement:16")!; // "Si tuviera más tiempo, me quedaría aquí un año entero."
const card: AttemptCard = { prompt: s.en, reference: s.es, level: s.level, items: s.items };

/** A reply in the schema's shape, every item right unless overridden. */
function reply(overrides: Record<string, object> = {}, extra: object = {}) {
  return JSON.stringify({
    checks: card.items.map((c, i) => ({
      itemId: c.itemId, skill: c.skill, slot: i + 1, expected: c.expect, produced: c.expect, correct: true,
      errorTags: [], confusedWith: null, features: "", confidence: 0.9, ...overrides[c.itemId],
    })),
    feedback: "Nice work.",
    ...extra,
  });
}

describe("transcription prompt", () => {
  it("is blind: it never contains the card's answer", () => {
    expect(TRANSCRIBE_INSTRUCTIONS).not.toContain(s.es);
    expect(TRANSCRIBE_INSTRUCTIONS).toMatch(/never correct/i);
  });
});

describe("grade request and schema", () => {
  it("gives the grader the card, the items' rules and allowed tags, and the transcript", () => {
    const req = JSON.parse(gradeRequest(card, "si tenía más tiempo"));
    expect(req.transcript).toBe("si tenía más tiempo");
    expect(req.card.oneCorrectAnswer).toBe(s.es);
    const gram = req.card.items.find((i: { itemId: string }) => i.itemId === "es:gram:imperfect-subjunctive-form");
    expect(gram.rule).toBeTruthy();
    expect(gram.allowedErrorCategories).toContain("mood");
  });

  it("limits item ids and skills to the card's, and requires every field (strict modes need it)", () => {
    const schema = gradeSchema(card) as any;
    const check = schema.properties.checks.items;
    expect(check.properties.itemId.enum).toEqual([...new Set(card.items.map((c) => c.itemId))]);
    expect(check.required).toEqual(Object.keys(check.properties));
    expect(Object.keys(gradeSchema(card, true).properties)[0]).toBe("transcript");
  });
});

describe("parseGrade", () => {
  it("turns a reply into checks the ledger accepts", () => {
    const g = parseGrade(reply({
      "es:gram:imperfect-subjunctive-form": {
        correct: false, expected: "tuviera", produced: "tenía", features: "Mood=Sub|Tense=Imp|Person=1",
        errorTags: ["es:mood:subjunctive-needed", "made-up", "en:mood:x"],
      },
    }), card);
    expect(g.correct).toBe(false);
    const bad = g.checks.find((c) => c.itemId === "es:gram:imperfect-subjunctive-form")!;
    expect(bad).toMatchObject({ correct: false, expected: "tuviera", produced: "tenía", errorTags: ["es:mood:subjunctive-needed"] });
    expect(bad.features).toEqual({ Mood: "Sub", Tense: "Imp", Person: "1" });
    for (const c of g.checks) expect(validateFact(c)).toBeNull();
  });

  it("refuses a reply that skips an item: a missing fact is not a correct fact", () => {
    const r = JSON.parse(reply());
    r.checks.pop();
    expect(() => parseGrade(r, card)).toThrow(GraderOutputError);
  });

  it("ignores items that aren't on the card and duplicate checks", () => {
    const r = JSON.parse(reply());
    r.checks.push({ ...r.checks[0], itemId: "es:vocab:casa:noun" }, { ...r.checks[0], correct: false });
    const g = parseGrade(r, card);
    expect(g.checks).toHaveLength(card.items.length);
    expect(g.checks[0].correct).toBe(true);
  });

  it("refuses non-JSON, but accepts JSON wrapped in a code fence", () => {
    expect(() => parseGrade("Sure! Here's the grade", card)).toThrow(GraderOutputError);
    expect(parseGrade("```json\n" + reply() + "\n```", card).correct).toBe(true);
  });

  it("keeps confusedWith only for a real corpus item, clears tags on correct checks, clamps confidence", () => {
    const g = parseGrade(reply({
      "es:vocab:entero:adjective": { correct: false, confusedWith: "es:vocab:todo:determiner", errorTags: ["es:lexical:other-word"] },
      "es:vocab:tiempo:noun": { correct: true, errorTags: ["es:lexical:x"], confidence: 7 },
      "es:vocab:quedar:verb": { correct: false, confusedWith: "es:vocab:not-a-word:noun", produced: null },
    }), card);
    const by = Object.fromEntries(g.checks.map((c) => [c.itemId, c]));
    expect(by["es:vocab:tiempo:noun"]).toMatchObject({ errorTags: [], confidence: 1 });
    expect(by["es:vocab:entero:adjective"].confusedWith).toBe("es:vocab:todo:determiner");
    expect(by["es:vocab:quedar:verb"].confusedWith).toBeUndefined();
    expect(by["es:vocab:quedar:verb"].produced).toBeNull();
  });

  it("returns the transcript on the one-call path", () => {
    expect(parseGrade(reply({}, { transcript: " si tuviera eh más tiempo " }), card).transcript).toBe("si tuviera eh más tiempo");
  });
});

describe("parseFeatures", () => {
  it("reads UD feature strings and drops junk", () => {
    expect(parseFeatures("Gender=Fem|Number=Sing")).toEqual({ Gender: "Fem", Number: "Sing" });
    expect(parseFeatures("nonsense|Tense=Past")).toEqual({ Tense: "Past" });
    expect(parseFeatures("")).toBeUndefined();
  });
});
