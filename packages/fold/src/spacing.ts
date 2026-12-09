// Spaced repetition as a pure left fold over one item's facts.
//
// The ledger has one row per (attempt, item, skill). For spacing we care about
// "did the learner get this item right on this attempt?", so facts are first
// collapsed to one event per (attempt, item): correct only if every skill was.
// Then each item's events are folded in ledger order (created_at, id) through a
// small SM-2-style step. Items are independent, so this parallelises and caches
// per item, and replaying the ledger always gives the same schedule.

import { isProduction } from "./mastery.js";
export const DAY_MS = 86_400_000;

/** The fields of a fact the scheduler reads. @dimelo/db's Fact satisfies it. */
export interface SchedFact {
  id?: string | number;
  attemptId: string;
  itemId: string;
  correct: boolean;
  errorTags?: readonly string[];
  createdAt: Date | string | number;
  /** Recognition facts (skill "recognize") are skipped: spacing is about producing. */
  skill?: string;
}

/** One answer to one item: all of that attempt's facts for the item, merged. */
export interface ItemEvent {
  attemptId: string;
  itemId: string;
  correct: boolean;
  errorTags: string[];
  at: number;
}

export interface ItemSchedule {
  itemId: string;
  attempts: number;
  /** Correct answers in a row since the last miss. */
  streak: number;
  lapses: number;
  /** Interval multiplier, SM-2 style: starts at 2.5, drops 0.2 per miss, floor 1.3. */
  ease: number;
  intervalDays: number;
  firstSeen: number;
  lastSeen: number;
  /** When the item should next be tested (ms since epoch). */
  due: number;
  /** Right the very first time it was asked: the learner already knew it. */
  knownOnSight: boolean;
  lastCorrect: boolean;
  /** Error tags from the most recent misses, newest last, at most 5. */
  recentErrors: string[];
}

export const SPACING = {
  startEase: 2.5,
  minEase: 1.3,
  easePenalty: 0.2,
  /** A word you knew on sight still gets one check, a few days later. */
  knownOnSightDays: 4,
  /** After learning (or relearning) an item, the first and second intervals. */
  firstIntervalDays: 1,
  secondIntervalDays: 3,
  maxIntervalDays: 365,
  recentErrors: 5,
} as const;

const time = (t: Date | string | number) => (t instanceof Date ? t.getTime() : typeof t === "number" ? t : Date.parse(t));

function cmpFacts(a: SchedFact, b: SchedFact) {
  const d = time(a.createdAt) - time(b.createdAt);
  if (d !== 0) return d;
  const ai = a.id === undefined ? 0 : Number(a.id);
  const bi = b.id === undefined ? 0 : Number(b.id);
  return ai - bi;
}

/** Ledger order, then one event per (attempt, item). Order of the input doesn't matter. */
export function toEvents(facts: readonly SchedFact[]): ItemEvent[] {
  const sorted = facts.filter(isProduction).sort(cmpFacts);
  const byKey = new Map<string, ItemEvent>();
  const out: ItemEvent[] = [];
  for (const f of sorted) {
    const key = `${f.attemptId}\u0000${f.itemId}`;
    const ev = byKey.get(key);
    if (ev) {
      ev.correct &&= f.correct;
      for (const t of f.errorTags ?? []) if (!ev.errorTags.includes(t)) ev.errorTags.push(t);
    } else {
      const e: ItemEvent = { attemptId: f.attemptId, itemId: f.itemId, correct: f.correct, errorTags: [...(f.errorTags ?? [])], at: time(f.createdAt) };
      byKey.set(key, e);
      out.push(e);
    }
  }
  return out;
}

/** One step of the memory model. Pure: returns a new state. */
export function step(s: ItemSchedule | undefined, ev: ItemEvent): ItemSchedule {
  if (!s) {
    const interval = ev.correct ? SPACING.knownOnSightDays : 0;
    return {
      itemId: ev.itemId,
      attempts: 1,
      streak: ev.correct ? 1 : 0,
      lapses: ev.correct ? 0 : 1,
      ease: ev.correct ? SPACING.startEase : SPACING.startEase - SPACING.easePenalty,
      intervalDays: interval,
      firstSeen: ev.at,
      lastSeen: ev.at,
      due: ev.at + interval * DAY_MS,
      knownOnSight: ev.correct,
      lastCorrect: ev.correct,
      recentErrors: ev.correct ? [] : ev.errorTags.slice(-SPACING.recentErrors),
    };
  }
  const base = { ...s, attempts: s.attempts + 1, lastSeen: ev.at, lastCorrect: ev.correct };
  if (!ev.correct) {
    return {
      ...base,
      streak: 0,
      lapses: s.lapses + 1,
      ease: Math.max(SPACING.minEase, s.ease - SPACING.easePenalty),
      intervalDays: 0,
      due: ev.at,
      recentErrors: [...s.recentErrors, ...ev.errorTags].slice(-SPACING.recentErrors),
    };
  }
  const elapsedDays = (ev.at - s.lastSeen) / DAY_MS;
  let interval: number;
  if (!s.lastCorrect) interval = SPACING.firstIntervalDays; // relearned, often minutes later in the same session
  else if (s.streak === 1 && !s.knownOnSight) interval = SPACING.secondIntervalDays;
  else if (elapsedDays < s.intervalDays / 2) interval = s.intervalDays; // reviewed early: no credit
  else interval = Math.max(s.intervalDays, elapsedDays) * s.ease; // late and still right: full credit
  interval = Math.min(SPACING.maxIntervalDays, Math.max(SPACING.firstIntervalDays, interval));
  return { ...base, streak: s.streak + 1, intervalDays: interval, due: ev.at + interval * DAY_MS };
}

/** Fold the whole ledger into one schedule per item. */
export function foldSchedules(facts: readonly SchedFact[]): Map<string, ItemSchedule> {
  return foldEvents(toEvents(facts));
}

/** Same, from events already in ledger order. */
export function foldEvents(events: readonly ItemEvent[]): Map<string, ItemSchedule> {
  const out = new Map<string, ItemSchedule>();
  for (const ev of events) out.set(ev.itemId, step(out.get(ev.itemId), ev));
  return out;
}

/**
 * Error tags the learner keeps hitting: seen at least `min` times in the last
 * `window` events. Most frequent first, ties by tag.
 */
export function recurringTags(events: readonly ItemEvent[], window = 60, min = 2): string[] {
  const counts = new Map<string, number>();
  for (const ev of events.slice(-window)) for (const t of ev.errorTags) counts.set(t, (counts.get(t) ?? 0) + 1);
  return [...counts].filter(([, n]) => n >= min).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([t]) => t);
}
