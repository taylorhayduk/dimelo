// Weak spots: the items you keep getting wrong, folded from the ledger alone.
// The lesson agent's first tool. Pure and deterministic, like the rest of the fold.
import { isProduction } from "./mastery.js";

export interface WeakFact {
  itemId: string;
  correct: boolean;
  skill?: string;
  errorTags?: readonly string[];
  /** What the learner said or typed, when the ledger has it. */
  produced?: string | null;
  expected?: string | null;
  createdAt: Date | string | number;
}

export interface WeakSpot {
  itemId: string;
  attempts: number;
  misses: number;
  /** Whether the most recent attempt was right. */
  lastCorrect: boolean;
  lastSeen: string;
  /** Error tags from misses, most frequent first. */
  errorTags: string[];
  /** Up to three recent misses: what was expected and what was said. */
  recentMisses: { expected: string | null; produced: string | null }[];
}

const time = (t: WeakFact["createdAt"]) => (t instanceof Date ? t.getTime() : new Date(t).getTime());

/**
 * Items with at least one miss that are still shaky: the last attempt was wrong,
 * or at least a third of attempts were. Recognition facts (Spanish -> English)
 * don't count, as everywhere else in the fold. Ranked by misses, then by how
 * recently the item was missed.
 */
export function weakSpots(facts: Iterable<WeakFact>, limit = 5): WeakSpot[] {
  const sorted = [...facts].filter(isProduction).sort((a, b) => time(a.createdAt) - time(b.createdAt));
  const byItem = new Map<string, { facts: WeakFact[]; lastMiss: number }>();
  for (const f of sorted) {
    const e = byItem.get(f.itemId) ?? { facts: [], lastMiss: -Infinity };
    e.facts.push(f);
    if (!f.correct) e.lastMiss = time(f.createdAt);
    byItem.set(f.itemId, e);
  }
  const spots: (WeakSpot & { lastMiss: number })[] = [];
  for (const [itemId, { facts: fs, lastMiss }] of byItem) {
    const misses = fs.filter((f) => !f.correct);
    const last = fs[fs.length - 1];
    if (!misses.length || (last.correct && misses.length * 3 < fs.length)) continue;
    const tags = new Map<string, number>();
    for (const m of misses) for (const t of m.errorTags ?? []) tags.set(t, (tags.get(t) ?? 0) + 1);
    spots.push({
      itemId,
      attempts: fs.length,
      misses: misses.length,
      lastCorrect: last.correct,
      lastSeen: new Date(time(last.createdAt)).toISOString(),
      errorTags: [...tags].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([t]) => t),
      recentMisses: misses.slice(-3).reverse().map((m) => ({ expected: m.expected ?? null, produced: m.produced ?? null })),
      lastMiss,
    });
  }
  spots.sort((a, b) => b.misses - a.misses || b.lastMiss - a.lastMiss || a.itemId.localeCompare(b.itemId));
  return spots.slice(0, Math.max(0, limit)).map(({ lastMiss: _, ...s }) => s);
}
