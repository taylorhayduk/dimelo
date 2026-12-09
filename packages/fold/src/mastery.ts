// Mastery levels as a monoid.
//
// Each fact moves an item between seven levels. A right answer moves it up one, a
// miss drops it two, and a word you get right the very first time goes straight to
// "active". Those rules are a function from level to level, so one fact is a lookup
// table of 7 entries, and a run of facts is the composition of their tables.
// Composition is associative and the identity table is the empty run: a monoid.
// So you can fold any slice of the ledger on its own (a snapshot, a day, a parallel
// chunk) and combine the results, and get exactly what a full replay gives.

/** Level names, index = level. 0 means "never tested". */
export const MASTERY = ["new", "seen", "familiar", "passive", "active", "solid", "mastered"] as const;
export type MasteryName = (typeof MASTERY)[number];
export type Level = 0 | 1 | 2 | 3 | 4 | 5 | 6;

/** "Active or better": the user can produce the word. This is what "known" means in every estimate. */
export const ACTIVE: Level = 4;
const TOP = 6;

/** What the fold needs from a fact. @dimelo/db's Fact satisfies it. */
export interface FoldFact {
  itemId: string;
  correct: boolean;
  /** Facts for a recognition skill (Spanish -> English) never count: see RECOGNITION_SKILLS. */
  skill?: string;
}

/**
 * Skills that test understanding, not producing: Spanish shown, English answered.
 * They're recorded in the ledger but kept out of mastery, spacing and every
 * estimate, because "known" here means you can say it.
 */
export const RECOGNITION_SKILLS: ReadonlySet<string> = new Set(["recognize"]);
export const isProduction = (f: { skill?: string }) => !f.skill || !RECOGNITION_SKILLS.has(f.skill);

/** A transformation of levels: next[level]. Seven entries. */
type Table = readonly Level[];

const IDENTITY: Table = [0, 1, 2, 3, 4, 5, 6];
const ON_RIGHT: Table = IDENTITY.map((l) => (l === 0 ? ACTIVE : Math.min(l + 1, TOP))) as Level[];
// A tested word never falls back to "new": a first miss lands on "seen".
const ON_MISS: Table = IDENTITY.map((l) => Math.max(l - 2, 1)) as Level[];

/** Per-item stats. Every field combines associatively. */
export interface ItemStats {
  /** Level transformation for this run of facts. */
  table: Table;
  n: number;
  correct: number;
}

export type MasteryState = ReadonlyMap<string, ItemStats>;

export const emptyMastery: MasteryState = new Map();

function combineStats(a: ItemStats, b: ItemStats): ItemStats {
  return { table: a.table.map((l) => b.table[l]), n: a.n + b.n, correct: a.correct + b.correct };
}

/** One fact as a monoid value. */
export function ofFact(f: FoldFact): MasteryState {
  if (!isProduction(f)) return emptyMastery;
  return new Map([[f.itemId, { table: f.correct ? ON_RIGHT : ON_MISS, n: 1, correct: f.correct ? 1 : 0 }]]);
}

/** a then b. Associative, with emptyMastery as identity. Not commutative: order matters. */
export function combine(a: MasteryState, b: MasteryState): MasteryState {
  const out = new Map(a);
  for (const [k, s] of b) {
    const prev = out.get(k);
    out.set(k, prev ? combineStats(prev, s) : s);
  }
  return out;
}

/**
 * Fold facts in ledger order, (created_at, id), as listFacts returns them.
 * Facts for every skill of an item count towards that item's level. Ids the
 * corpus no longer knows still fold; the views just skip them.
 */
export function foldMastery(facts: Iterable<FoldFact>): MasteryState {
  const out = new Map<string, ItemStats>();
  for (const f of facts) {
    if (!isProduction(f)) continue;
    const prev = out.get(f.itemId);
    const one: ItemStats = { table: f.correct ? ON_RIGHT : ON_MISS, n: 1, correct: f.correct ? 1 : 0 };
    out.set(f.itemId, prev ? combineStats(prev, one) : one);
  }
  return out;
}

/** The item's level now: its table applied to "never tested". */
export function levelOf(state: MasteryState, itemId: string): Level {
  return state.get(itemId)?.table[0] ?? 0;
}

/** Plain data for tests and JSON: itemId -> { level, n, correct }. */
export function summarize(state: MasteryState): Record<string, { level: Level; n: number; correct: number }> {
  const out: Record<string, { level: Level; n: number; correct: number }> = {};
  for (const [k, s] of [...state].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    out[k] = { level: s.table[0], n: s.n, correct: s.correct };
  }
  return out;
}
