import { describe, expect, it } from "vitest";
import { weakSpots, type WeakFact } from "../src/index.js";

const at = (min: number) => new Date(Date.UTC(2026, 11, 10, 12, min)).toISOString();
const f = (itemId: string, correct: boolean, min: number, extra: Partial<WeakFact> = {}): WeakFact => ({ itemId, correct, createdAt: at(min), ...extra });

describe("weakSpots", () => {
  it("keeps items whose last try was a miss, or that are missed a third of the time", () => {
    const facts = [
      f("a", false, 1), f("a", true, 2), f("a", false, 3),              // last was a miss
      f("b", false, 1), f("b", true, 2), f("b", true, 3), f("b", true, 4), // recovered: 1 of 4
      f("c", true, 1), f("c", true, 2),                                  // never missed
      f("d", false, 1), f("d", true, 5),                                 // 1 of 2: still shaky
    ];
    expect(weakSpots(facts).map((s) => s.itemId)).toEqual(["a", "d"]);
  });

  it("ranks by misses, then the most recent miss, and respects the limit", () => {
    const facts = [f("x", false, 1), f("y", false, 2), f("z", false, 3), f("z", false, 4)];
    expect(weakSpots(facts).map((s) => s.itemId)).toEqual(["z", "y", "x"]);
    expect(weakSpots(facts, 1).map((s) => s.itemId)).toEqual(["z"]);
  });

  it("counts error tags across misses and keeps the latest misses first", () => {
    const facts = [
      f("ser", false, 1, { errorTags: ["es:verb:ser-estar"], expected: "es", produced: "está" }),
      f("ser", false, 2, { errorTags: ["es:verb:ser-estar", "es:agreement:gender"], expected: "es", produced: "estás" }),
    ];
    const [s] = weakSpots(facts);
    expect(s).toMatchObject({ attempts: 2, misses: 2, lastCorrect: false, errorTags: ["es:verb:ser-estar", "es:agreement:gender"] });
    expect(s.recentMisses[0]).toEqual({ expected: "es", produced: "estás" });
  });

  it("ignores recognition facts and is the same whatever order the facts come in", () => {
    const facts = [f("r", false, 1, { skill: "recognize" }), f("p", true, 2), f("p", false, 1)];
    expect(weakSpots(facts)).toEqual(weakSpots([...facts].reverse()));
    expect(weakSpots(facts).map((s) => s.itemId)).toEqual(["p"]); // r is recognition only; p is 1 miss of 2
  });
});
