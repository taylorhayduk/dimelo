// Placement: which sentences to show, and what level the graded answers point to.
import { LEVELS, type Level } from "@dimelo/corpus";

export type LevelTally = { level: Level; correct: number; total: number };

export type PlacementResult = {
  /** Best estimate so far, or null before anything is graded. */
  level: Level | null;
  /** Share of checked items right, per sentence level. */
  byLevel: (LevelTally & { share: number })[];
};

/** A level counts as reached when this share of its checked items was right. */
export const PASS_SHARE = 0.7;

/**
 * The placement level: climb from A1 while each level's sentences were mostly right
 * (>= 70% of their checked words and grammar points). Levels below where the
 * learner started count as reached; a level they never got to stops the climb.
 * Below A1's bar is still reported as A1: it's where the course starts.
 */
export function placementLevel(tallies: LevelTally[]): PlacementResult {
  const byLevel = LEVELS.flatMap((level) => {
    const rows = tallies.filter((t) => t.level === level);
    if (!rows.length) return [];
    const correct = rows.reduce((n, t) => n + t.correct, 0);
    const total = rows.reduce((n, t) => n + t.total, 0);
    return total ? [{ level, correct, total, share: correct / total }] : [];
  });
  if (!byLevel.length) return { level: null, byLevel };
  const first = LEVELS.indexOf(byLevel[0].level);
  let reached = Math.max(first - 1, 0);
  for (let i = first; i < LEVELS.length; i++) {
    const row = byLevel.find((r) => r.level === LEVELS[i]);
    if (!row || row.share < PASS_SHARE) break;
    reached = i;
  }
  return { level: LEVELS[reached], byLevel };
}
