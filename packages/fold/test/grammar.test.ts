import { describe, expect, it } from "vitest";
import { grammarEstimate } from "../src/index.js";

const LEVELS = ["A1", "A2", "B1"] as const;
const points = LEVELS.flatMap((level) => Array.from({ length: 10 }, (_, i) => ({ id: `${level}-${i}`, level })));
const from = (levels: Record<string, number>) => (id: string) => levels[id] ?? 0;
const some = (level: string, tested: number, active: number) =>
  Object.fromEntries(Array.from({ length: tested }, (_, i) => [`${level}-${i}`, i < active ? 4 : 2]));

describe("grammarEstimate", () => {
  it("reports nothing before anything is tested", () => {
    const e = grammarEstimate(points, () => 0, LEVELS);
    expect(e).toMatchObject({ level: null, tested: 0, total: 30, settled: false });
  });

  it("needs five tested points at a level", () => {
    expect(grammarEstimate(points, from(some("A1", 4, 4)), LEVELS).level).toBe(null);
    expect(grammarEstimate(points, from(some("A1", 5, 4)), LEVELS).level).toBe("A1");
  });

  it("needs 70% active or better", () => {
    expect(grammarEstimate(points, from(some("A1", 10, 6)), LEVELS)).toMatchObject({ level: null, settled: true });
    expect(grammarEstimate(points, from(some("A1", 10, 7)), LEVELS).level).toBe("A1");
  });

  it("needs every lower level reached", () => {
    const e = grammarEstimate(points, from({ ...some("A1", 10, 2), ...some("A2", 10, 10) }), LEVELS);
    expect(e.level).toBe(null);
    expect(e.rows.map((r) => r.reached)).toEqual([false, false, false]);
    const ok = grammarEstimate(points, from({ ...some("A1", 10, 9), ...some("A2", 10, 10) }), LEVELS);
    expect(ok).toMatchObject({ level: "A2", settled: false });
  });
});
