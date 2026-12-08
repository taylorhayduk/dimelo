import { describe, expect, it } from "vitest";
import { foldSchedules, recurringTags, SPACING, toEvents } from "../src/spacing.js";
import { DAY, fact, T0 } from "./helpers.js";

const id = "es:vocab:casa:noun";

describe("spacing fold", () => {
  it("right on first sight: known, checked again in a few days", () => {
    const s = foldSchedules([fact(id, true, T0)]).get(id)!;
    expect(s.knownOnSight).toBe(true);
    expect(s.due).toBe(T0 + SPACING.knownOnSightDays * DAY);
  });

  it("miss -> due now; then 1 day, 3 days, then growing by ease", () => {
    const facts = [fact(id, false, T0)];
    let s = foldSchedules(facts).get(id)!;
    expect(s.due).toBe(T0);
    expect(s.ease).toBeCloseTo(2.3);
    facts.push(fact(id, true, T0 + 5 * 60_000)); // retried in the same session
    s = foldSchedules(facts).get(id)!;
    expect(s.intervalDays).toBe(1);
    facts.push(fact(id, true, T0 + DAY));
    s = foldSchedules(facts).get(id)!;
    expect(s.intervalDays).toBe(3);
    facts.push(fact(id, true, T0 + 4 * DAY));
    s = foldSchedules(facts).get(id)!;
    expect(s.intervalDays).toBeCloseTo(3 * 2.3);
    expect(s.streak).toBe(3);
  });

  it("reviewing early earns no extra interval", () => {
    const facts = [fact(id, true, T0), fact(id, true, T0 + DAY)];
    const s = foldSchedules(facts).get(id)!;
    expect(s.intervalDays).toBe(SPACING.knownOnSightDays);
  });

  it("collapses an attempt's skills: one wrong skill makes the attempt a miss", () => {
    const evs = toEvents([
      fact(id, true, T0, { attemptId: "a1", skill: "recall" } as never),
      fact(id, false, T0, { attemptId: "a1", errorTags: ["es:gender:noun"] }),
    ]);
    expect(evs).toHaveLength(1);
    expect(evs[0]).toMatchObject({ correct: false, errorTags: ["es:gender:noun"] });
  });

  it("is replayable: input order doesn't matter", () => {
    const facts = [fact(id, false, T0), fact(id, true, T0 + 1000), fact("es:vocab:x:noun", true, T0 + 2000), fact(id, true, T0 + 2 * DAY)];
    const shuffled = [facts[2], facts[3], facts[0], facts[1]];
    expect(foldSchedules(shuffled)).toEqual(foldSchedules(facts));
  });

  it("finds recurring error tags", () => {
    const tag = (t: string, i: number) => fact(`es:vocab:w${i}:noun`, false, T0 + i, { errorTags: [t] });
    const evs = toEvents([tag("es:gender:noun", 1), tag("es:gender:noun", 2), tag("es:tense:past", 3)]);
    expect(recurringTags(evs)).toEqual(["es:gender:noun"]);
  });
});
