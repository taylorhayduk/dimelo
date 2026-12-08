// Grammar level from tested grammar points.
//
// A level counts as reached when at least 70% of the points tested at that level are
// active or better, at least 5 were tested, and every lower level is reached too.
// It's a deliberately plain rule: grammar points aren't ranked like words, so there's
// no curve to fit, and "70% of what you've been tested on, with enough tested" is easy
// to explain on screen.

export interface GrammarLevelRow<L extends string = string> {
  level: L;
  total: number;
  tested: number;
  active: number;
  reached: boolean;
}

export interface GrammarEstimate<L extends string = string> {
  /** Highest level reached, or null if not even the first. */
  level: L | null;
  /** False while the next level up still has fewer than minTested points tested. */
  settled: boolean;
  tested: number;
  total: number;
  rows: GrammarLevelRow<L>[];
}

export interface GrammarPoint<L extends string = string> {
  id: string;
  level: L;
}

export function grammarEstimate<L extends string>(
  points: readonly GrammarPoint<L>[],
  levelOf: (id: string) => number,
  levels: readonly L[],
  { threshold = 0.7, minTested = 5, active = 4 } = {},
): GrammarEstimate<L> {
  const rows: GrammarLevelRow<L>[] = levels.map((level) => ({ level, total: 0, tested: 0, active: 0, reached: false }));
  const byLevel = new Map(rows.map((r) => [r.level, r]));
  for (const p of points) {
    const row = byLevel.get(p.level);
    if (!row) continue;
    row.total++;
    const l = levelOf(p.id);
    if (l > 0) row.tested++;
    if (l >= active) row.active++;
  }
  let level: L | null = null, settled = true;
  for (const row of rows) {
    if (row.tested < minTested) { settled = row.total === 0; break; }
    if (row.active / row.tested < threshold) break;
    row.reached = true;
    level = row.level;
  }
  const tested = rows.reduce((s, r) => s + r.tested, 0);
  return { level, settled, tested, total: points.length, rows };
}
