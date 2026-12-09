import { describe, expect, it } from "vitest";
import { drillSpecs, grammarPartners, planRound, type CardCorpus } from "../src/cards.js";
import { foldMastery } from "../src/mastery.js";
import { schedule } from "../src/schedule.js";
import { foldSchedules } from "../src/spacing.js";
import { DAY, fact, fakeCorpus, T0, w } from "./helpers.js";

const base = fakeCorpus(200);
// Every fifth word is a verb, so drills have something to pick.
const corpus: CardCorpus = { ...base, vocab: base.vocab.map((v) => ({ ...v, pos: v.rank % 5 === 0 ? "verb" : "noun", id: v.rank % 5 === 0 ? v.id.replace(":noun", ":verb") : v.id })) };
const verb = (rank: number) => `es:vocab:w${rank}:verb`;
/** n right answers in a row, a day apart, ending a week before T0: due again by T0 at high levels. */
const rights = (id: string, n: number) => Array.from({ length: n }, (_, i) => fact(id, true, T0 - (30 - i) * DAY));

describe("planRound: card length grows with mastery", () => {
  it("asks probes as single words, a word you're learning as a phrase, a word you know in a sentence", () => {
    const facts = [
      fact(w(1), false, T0 - 2 * DAY), fact(w(1), true, T0 - DAY), // seen -> familiar: phrase
      ...rights(w(2), 2), // active and beyond: sentence
      ...rights("es:gram:a", 1),
    ];
    const { specs } = planRound(corpus, facts, T0 + 60 * DAY, { direction: "en-es", focus: "mix" });
    const by = (id: string) => specs.find((s) => s.targets[0] === id)!;
    expect(specs.filter((s) => s.kind === "probe").every((s) => s.length === "word")).toBe(true);
    expect(by(w(1)).length).toBe("phrase");
    expect(by(w(2))).toMatchObject({ length: "sentence", targets: [w(2), expect.stringMatching(/^es:gram:/)] });
  });

  it("gives a grammar card a sentence of its own, with no extra partner", () => {
    const { specs } = planRound(corpus, [], T0, { direction: "en-es", focus: "mix" });
    const g = specs.find((s) => s.kind === "grammar")!;
    expect(g).toMatchObject({ length: "sentence", targets: [g.targets[0]] });
  });

  it("asks a grammar point you're learning or reviewing in a sentence too", () => {
    const { specs } = planRound(corpus, [fact("es:gram:a", false, T0 - DAY)], T0, { direction: "en-es", focus: "weak" });
    expect(specs).toMatchObject([{ kind: "learn", length: "sentence", targets: ["es:gram:a"] }]);
  });

  it("'both' alternates direction for familiar items but always asks new ones in Spanish", () => {
    const facts = [w(1), w(2), w(3), w(4)].flatMap((id) => [fact(id, false, T0 - DAY)]);
    const { specs } = planRound(corpus, facts, T0, { direction: "both", focus: "mix" });
    expect(specs.filter((s) => s.kind === "probe").every((s) => s.direction === "en-es")).toBe(true);
    const learn = specs.filter((s) => s.kind === "learn").map((s) => s.direction);
    expect(learn).toContain("es-en");
    expect(learn).toContain("en-es");
  });

  it("asks everything Spanish -> English when that's the setting", () => {
    const { specs } = planRound(corpus, [], T0, { direction: "es-en", focus: "mix" });
    expect(specs.every((s) => s.direction === "es-en")).toBe(true);
  });
});

describe("weak spots", () => {
  it("only plans misses and reviews of items that lapsed, never probes or new grammar", () => {
    const facts = [
      fact(w(1), false, T0 - DAY), // learning
      fact(w(2), true, T0 - 20 * DAY), fact(w(2), false, T0 - 19 * DAY), fact(w(2), true, T0 - 18 * DAY), // lapsed, now due
      fact(w(3), true, T0 - 20 * DAY), // due, never lapsed: not a weak spot
    ];
    const { specs } = planRound(corpus, facts, T0, { direction: "en-es", focus: "weak" });
    expect(specs.map((s) => s.targets[0]).sort()).toEqual([w(1), w(2)]);
  });

  it("is an empty round when nothing has gone wrong", () => {
    expect(planRound(corpus, [], T0, { direction: "en-es", focus: "weak" }).specs).toEqual([]);
  });
});

describe("verb drill", () => {
  it("drills one tense over verbs you know first, then learning, then unseen frequent ones", () => {
    const facts = [...rights(verb(50), 2), fact(verb(10), false, T0 - DAY)];
    const specs = drillSpecs(corpus, foldMastery(facts), "es:gram:b", 4, "en-es");
    expect(specs.map((s) => s.targets)).toEqual([[verb(50), "es:gram:b"], [verb(10), "es:gram:b"], [verb(5), "es:gram:b"], [verb(15), "es:gram:b"]]);
    expect(specs.every((s) => s.kind === "drill" && s.length === "phrase")).toBe(true);
  });

  it("refuses an unknown drill", () => {
    expect(() => planRound(corpus, [], T0, { direction: "en-es", focus: "drill", drill: "es:gram:nope" })).toThrow(RangeError);
  });
});

describe("recognition stays out of production", () => {
  it("Spanish -> English answers don't move mastery, spacing or the deck", () => {
    const rec = [fact(w(7), true, T0 - DAY, { skill: "recognize" }), fact(w(8), false, T0 - DAY, { skill: "recognize" })];
    expect(foldMastery(rec).size).toBe(0);
    expect(foldSchedules(rec).size).toBe(0);
    expect(schedule(corpus, rec, T0)).toEqual(schedule(corpus, [], T0));
  });
});

describe("grammarPartners", () => {
  it("prefers grammar you've met but not mastered, weakest first, and never a locked point", () => {
    const m = foldMastery([fact("es:gram:d", false, T0 - DAY), ...rights("es:gram:a", 2)]);
    const p = grammarPartners(corpus, m);
    expect(p[0]).toBe("es:gram:d");
    expect(p).not.toContain("es:gram:c"); // needs b and w1
  });
});

describe("no repeats: what you were just asked rests", () => {
  const MIN = 60_000;
  const ids = (specs: { targets: string[] }[]) => specs.map((s) => s.targets[0]);

  it("leaves out items asked a moment ago, even before their answers are graded", () => {
    const first = planRound(corpus, [], T0, { direction: "en-es", focus: "mix" }).specs;
    const recent = first.flatMap((s) => s.targets.map((itemId) => ({ itemId, at: T0 + MIN, graded: false })));
    const second = planRound(corpus, [], T0 + 2 * MIN, { direction: "en-es", focus: "mix" }, { recent }).specs;
    expect(second.length).toBeGreaterThan(0);
    expect(ids(second).filter((id) => ids(first).includes(id))).toEqual([]);
  });

  it("brings a graded item back once its cooldown is over, but never an ungraded one", () => {
    const facts = [fact(w(1), false, T0 - DAY), fact(w(2), false, T0 - DAY)];
    const recent = [{ itemId: w(1), at: T0 - 30 * MIN, graded: true }, { itemId: w(2), at: T0 - 30 * MIN, graded: false }];
    const planned = ids(planRound(corpus, facts, T0, { direction: "en-es", focus: "mix" }, { recent }).specs);
    expect(planned).toContain(w(1));
    expect(planned).not.toContain(w(2));
  });

  it("lets cooling misses back into a weak-spots round rather than leave it empty", () => {
    const facts = [fact(w(1), false, T0 - MIN)];
    const recent = [{ itemId: w(1), at: T0 - MIN, graded: true }];
    expect(ids(planRound(corpus, facts, T0, { direction: "en-es", focus: "weak" }, { recent }).specs)).toEqual([w(1)]);
  });

  it("drills other verbs next round, the ones just drilled going last", () => {
    const recent = [verb(5), verb(10)].map((itemId) => ({ itemId, at: T0 - MIN, graded: true }));
    const { specs } = planRound(corpus, [], T0, { direction: "en-es", focus: "drill", drill: "es:gram:b", size: 3 }, { recent });
    expect(ids(specs)).toEqual([verb(15), verb(20), verb(25)]);
  });
});
