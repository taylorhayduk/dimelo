// "What should I study next?" as a pure function of (corpus, facts, now).
//
// A deck blends four kinds of card:
//   review  - seen, last answer right, now due (spaced repetition)
//   learn   - seen, last answer wrong: the unknowns you've already found, most frequent first
//   probe   - never seen vocab, picked to fill the word map fast (see pickProbes)
//   grammar - a grammar point not tried yet whose prerequisites you know
// Recurring error tags boost the items and grammar points that carry them.
//
// No clocks, no randomness, no I/O: the same inputs always give the same deck, so
// any deck can be replayed from the ledger, and every card says why it was picked.
import { ACTIVE, foldMastery, levelOf } from "./mastery.js";
import { latentEstimate, pKnown as curveAt } from "./estimate.js";
import { DAY_MS, foldEvents, recurringTags, toEvents, type ItemSchedule, type SchedFact } from "./spacing.js";

/** The parts of a corpus the scheduler reads. @dimelo/corpus's Corpus satisfies it. */
export interface SchedCorpus {
  vocab: readonly { id: string; rank: number; priority: number; level: string; prerequisites: readonly string[] }[];
  grammar: readonly { id: string; level: string; prerequisites: readonly string[]; errorTags: readonly string[] }[];
}

export type CardKind = "review" | "learn" | "probe" | "grammar";

export type Why =
  | { kind: "review"; dueSinceDays: number; intervalDays: number; streak: number; lapses: number; boostedBy: string[] }
  | { kind: "learn"; missedAt: number; attempts: number; lapses: number; rank?: number; boostedBy: string[] }
  | { kind: "probe"; band: { from: number; to: number }; pKnown: number; pSource: "estimate" | "band"; bandSeen: number; bandSize: number; gap: { from: number; to: number }; rank: number }
  | { kind: "grammar"; level: string; prerequisites: string[]; boostedBy: string[] };

export interface PlannedCard {
  itemId: string;
  kind: CardKind;
  /** Higher was more urgent within its kind. For "Why this card?", not for comparing kinds. */
  score: number;
  why: Why;
}

export interface Plan {
  cards: PlannedCard[];
  /** How the deck's slots were split, and the inputs behind that split. */
  mix: { size: number; quotas: Record<CardKind, number>; probeShare: number; seenVocab: number; due: number; learning: number };
  recurringTags: string[];
  bands: BandStat[];
}

export interface BandStat {
  from: number;
  to: number;
  size: number;
  seen: number;
  /** Seen items in the band that were right on first sight. */
  knownOnSight: number;
  pKnown: number;
  pSource: "estimate" | "band";
  /** How much one more probe here is worth. */
  value: number;
}

export interface ScheduleOptions {
  /** Cards in the deck. Default 20. */
  size?: number;
  /**
   * P(known) for a vocab rank. Default: the vocab estimate's own curve (latentEstimate
   * over every answer on every tested word), so probing and the estimate always agree. "band" uses each band's first-sight hit rate instead.
   */
  pKnown?: ((rank: number) => number) | "band";
  /** Whether an item counts as known for prerequisite gating. Default: mastery level ACTIVE or better. */
  isKnown?: (itemId: string) => boolean;
  /** Items to leave out, e.g. cards already queued in an open session. */
  exclude?: ReadonlySet<string>;
  /**
   * "mix" (default): reviews, learning, new grammar and probes. "weak": only what
   * you've got wrong: items whose last answer was a miss, and due reviews of items
   * with lapses or a recurring mistake. No probes, no new grammar.
   */
  focus?: "mix" | "weak";
}

export const MIX = {
  /** Share of the deck spent probing while the map is empty, and once it's well filled. */
  probeShareStart: 0.6,
  probeShareEnd: 0.2,
  /** Seen vocab at which probing reaches its floor. */
  probeRampItems: 400,
  /** Reviews can take at most this share, so a backlog never crowds out new material. */
  maxReviewShare: 0.5,
  /** Grammar slots per deck when some point is unlocked. */
  grammarSlots: 2,
  /** Probability floor added to every band so no band is ever starved: the swiss cheese keeps filling. */
  bandFloor: 0.02,
  recurringBoost: 0.5,
} as const;

/** Geometric rank bands, because P(known) falls roughly linearly in ln(rank): 1-64, 65-128, 129-256, ... */
export function rankBands(maxRank: number, first = 64): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = [];
  for (let from = 1, to = first; from <= maxRank; from = to + 1, to *= 2) out.push({ from, to: Math.min(to, maxRank) });
  return out;
}

const LEVEL_WEIGHT: Record<string, number> = { A1: 1, A2: 0.85, B1: 0.7, B2: 0.55, C1: 0.4, C2: 0.3 };
const round = (x: number, d = 3) => Math.round(x * 10 ** d) / 10 ** d;

export function schedule(corpus: SchedCorpus, facts: readonly SchedFact[], now: Date | number, opts: ScheduleOptions = {}): Plan {
  const t = now instanceof Date ? now.getTime() : now;
  const size = opts.size ?? 20;
  const exclude = opts.exclude ?? new Set<string>();
  const events = toEvents(facts.filter((f) => new Date(f.createdAt).getTime() <= t));
  const sched = foldEvents(events);
  const mastery = foldMastery(events);
  const isKnown = opts.isKnown ?? ((id: string) => levelOf(mastery, id) >= ACTIVE);
  const recurring = recurringTags(events);
  const boostOf = (tags: readonly string[]) => tags.filter((x) => recurring.includes(x));

  const vocabById = new Map(corpus.vocab.map((v) => [v.id, v]));
  const gramById = new Map(corpus.grammar.map((g, i) => [g.id, { ...g, order: i }]));
  const prereqsMet = (ids: readonly string[]) => ids.every(isKnown);

  // Reviews: due now, last answer right. Most overdue (relative to interval) first, frequent words first.
  const reviews: PlannedCard[] = [];
  // Learn: last answer wrong. Most needed first: frequency (or level for grammar), recurring mistakes boosted.
  const learn: PlannedCard[] = [];
  for (const s of sched.values()) {
    if (exclude.has(s.itemId)) continue;
    const v = vocabById.get(s.itemId);
    const g = gramById.get(s.itemId);
    if (!v && !g) continue; // item left the corpus
    const weight = v ? v.priority / 100 : LEVEL_WEIGHT[g!.level] ?? 0.5;
    const boostedBy = boostOf([...s.recentErrors, ...(g?.errorTags ?? [])]);
    const boost = 1 + MIX.recurringBoost * Math.min(boostedBy.length, 2);
    if (s.lastCorrect) {
      if (s.due > t) continue;
      const overdue = (t - s.due) / DAY_MS;
      const urgency = 1 + overdue / Math.max(1, s.intervalDays);
      reviews.push({
        itemId: s.itemId, kind: "review", score: round(urgency * weight * boost),
        why: { kind: "review", dueSinceDays: round(overdue, 2), intervalDays: round(s.intervalDays, 2), streak: s.streak, lapses: s.lapses, boostedBy },
      });
    } else {
      learn.push({
        itemId: s.itemId, kind: "learn", score: round(weight * boost),
        why: { kind: "learn", missedAt: s.lastSeen, attempts: s.attempts, lapses: s.lapses, rank: v?.rank, boostedBy },
      });
    }
  }
  const byScore = (a: PlannedCard, b: PlannedCard) => b.score - a.score || a.itemId.localeCompare(b.itemId);
  reviews.sort(byScore);
  learn.sort(byScore);

  // New grammar: untried, prerequisites known. Curriculum order, recurring mistakes first.
  const grammarNew: PlannedCard[] = [];
  for (const g of gramById.values()) {
    if (sched.has(g.id) || exclude.has(g.id) || !prereqsMet(g.prerequisites)) continue;
    const boostedBy = boostOf(g.errorTags);
    grammarNew.push({
      itemId: g.id, kind: "grammar", score: round((boostedBy.length ? 1000 : 0) + (gramById.size - g.order)),
      why: { kind: "grammar", level: g.level, prerequisites: [...g.prerequisites], boostedBy },
    });
  }
  grammarNew.sort(byScore);

  // Probes: unseen vocab.
  const seenVocab = corpus.vocab.filter((v) => sched.has(v.id)).length;
  const ramp = Math.min(1, seenVocab / MIX.probeRampItems);
  const probeShare = MIX.probeShareStart + (MIX.probeShareEnd - MIX.probeShareStart) * ramp;
  let pFn: ((rank: number) => number) | undefined;
  if (opts.pKnown === undefined) {
    const total = corpus.vocab.length;
    const answered = corpus.vocab.flatMap((v) => {
      const s = mastery.get(v.id);
      return s ? [{ rank: v.rank, attempts: s.n, correct: s.correct }] : [];
    });
    const fit = latentEstimate(answered, { total })?.fit;
    pFn = (rank) => (fit ? curveAt(fit, rank) : curveAt({ a: 0, b: -1.5, pivot: total / 4, cov: [[0, 0], [0, 0]] }, rank));
  } else if (opts.pKnown !== "band") pFn = opts.pKnown;
  const bands = bandStats(corpus, sched, pFn);

  if (opts.focus === "weak") {
    const weakReviews = reviews.filter((r) => r.why.kind === "review" && (r.why.lapses > 0 || r.why.boostedBy.length > 0));
    const nLearn = Math.min(learn.length, size);
    const nReview = Math.min(weakReviews.length, size - nLearn);
    return {
      cards: interleave({ review: weakReviews.slice(0, nReview), learn: learn.slice(0, nLearn), probe: [], grammar: [] }),
      mix: { size, quotas: { review: nReview, learn: nLearn, probe: 0, grammar: 0 }, probeShare: 0, seenVocab: corpus.vocab.filter((v) => sched.has(v.id)).length, due: reviews.length, learning: learn.length },
      recurringTags: recurring,
      bands: [],
    };
  }

  // Split the slots, then hand unused slots on: review -> grammar -> learn -> probe -> back round.
  const quotas: Record<CardKind, number> = { review: 0, learn: 0, probe: 0, grammar: 0 };
  quotas.review = Math.min(reviews.length, Math.floor(size * MIX.maxReviewShare));
  quotas.grammar = Math.min(grammarNew.length, MIX.grammarSlots, size - quotas.review);
  const unseenVocab = corpus.vocab.filter((v) => !sched.has(v.id) && !exclude.has(v.id)).length;
  quotas.probe = Math.min(unseenVocab, Math.round(size * probeShare), size - quotas.review - quotas.grammar);
  quotas.learn = Math.min(learn.length, size - quotas.review - quotas.grammar - quotas.probe);
  let spare = size - quotas.review - quotas.grammar - quotas.probe - quotas.learn;
  const caps: Record<CardKind, number> = { review: reviews.length, learn: learn.length, probe: unseenVocab, grammar: grammarNew.length };
  for (const k of ["review", "learn", "probe", "grammar"] as const) {
    const more = Math.min(spare, caps[k] - quotas[k]);
    quotas[k] += more;
    spare -= more;
  }

  const probes = pickProbes(corpus, sched, bands, quotas.probe, exclude);
  const cards = interleave({
    review: reviews.slice(0, quotas.review),
    learn: learn.slice(0, quotas.learn),
    probe: probes,
    grammar: grammarNew.slice(0, quotas.grammar),
  });
  return {
    cards,
    mix: { size, quotas, probeShare: round(probeShare), seenVocab, due: reviews.length, learning: learn.length },
    recurringTags: recurring,
    bands,
  };
}

/**
 * Per-band coverage and the value of probing there. Value is the expected information
 * of one probe, p(1-p), plus a small floor, times the share of the band still unseen.
 * So bands you clearly know (p near 1) and bands far past your level (p near 0) get
 * thinned, and the boundary, where a probe actually tells us something, gets most.
 */
export function bandStats(corpus: SchedCorpus, sched: ReadonlyMap<string, ItemSchedule>, pKnown?: (rank: number) => number): BandStat[] {
  const maxRank = corpus.vocab.reduce((m, v) => Math.max(m, v.rank), 0);
  return rankBands(maxRank).map(({ from, to }) => {
    let size = 0, seen = 0, known = 0;
    for (const v of corpus.vocab) {
      if (v.rank < from || v.rank > to) continue;
      size++;
      const s = sched.get(v.id);
      if (s) { seen++; if (s.knownOnSight) known++; }
    }
    const mid = Math.round(Math.sqrt(from * to));
    // Without an estimator: the band's own first-sight rate, with a prior that leans
    // "known" for frequent words and "unknown" for rare ones.
    const prior = Math.max(0.05, Math.min(0.95, 1.2 - 0.12 * Math.log(mid)));
    const p = pKnown ? pKnown(mid) : (known + 2 * prior) / (seen + 2);
    const unseenShare = size ? (size - seen) / size : 0;
    const value = unseenShare * (p * (1 - p) + MIX.bandFloor);
    return { from, to, size, seen, knownOnSight: known, pKnown: round(p), pSource: pKnown ? "estimate" : "band", value: round(value, 5) };
  });
}

/**
 * Choose `n` unseen words to probe. Bands are chosen greedily by value, each pick
 * halving that band's value for the rest of this deck so probes spread out. Inside a
 * band the pick bisects: the unseen word in the middle of the longest run of unseen
 * ranks. Over many sessions the map fills like swiss cheese, evenly, instead of
 * top-down by frequency.
 */
export function pickProbes(corpus: SchedCorpus, sched: ReadonlyMap<string, ItemSchedule>, bands: BandStat[], n: number, exclude: ReadonlySet<string> = new Set()): PlannedCard[] {
  const taken = new Set<string>();
  const byBand = bands.map((b) => corpus.vocab.filter((v) => v.rank >= b.from && v.rank <= b.to).sort((x, y) => x.rank - y.rank));
  const value = bands.map((b) => b.value);
  const seenInBand = bands.map((b) => b.seen);
  const picks = bands.map(() => 0);
  const out: PlannedCard[] = [];
  while (out.length < n) {
    let bi = -1;
    for (let i = 0; i < bands.length; i++) if (value[i] > 0 && (bi < 0 || value[i] > value[bi])) bi = i;
    if (bi < 0) break;
    const items = byBand[bi];
    const open = (v: (typeof items)[number]) => !sched.has(v.id) && !taken.has(v.id) && !exclude.has(v.id);
    // Longest run of consecutive open items (by rank order), then its middle.
    let best = { start: -1, len: 0 };
    for (let i = 0; i < items.length; ) {
      if (!open(items[i])) { i++; continue; }
      let j = i;
      while (j < items.length && open(items[j])) j++;
      if (j - i > best.len) best = { start: i, len: j - i };
      i = j;
    }
    if (best.len === 0) { value[bi] = 0; continue; }
    const pick = items[best.start + Math.floor((best.len - 1) / 2)];
    taken.add(pick.id);
    picks[bi]++;
    value[bi] = bands[bi].value / (1 + picks[bi]);
    const b = bands[bi];
    out.push({
      itemId: pick.id, kind: "probe", score: b.value,
      why: {
        kind: "probe", band: { from: b.from, to: b.to }, pKnown: b.pKnown, pSource: b.pSource,
        bandSeen: seenInBand[bi], bandSize: b.size,
        gap: { from: items[best.start].rank, to: items[best.start + best.len - 1].rank }, rank: pick.rank,
      },
    });
  }
  return out;
}

/**
 * Spread each kind evenly through the deck (card i of k kinds sits at (i + 0.5) / count),
 * so probes, reviews and new material alternate instead of arriving in blocks.
 * Opens with a review when there is one: an easy first card.
 */
export function interleave(groups: Record<CardKind, PlannedCard[]>): PlannedCard[] {
  const order: CardKind[] = ["review", "learn", "grammar", "probe"];
  const slots: { key: number; tie: number; card: PlannedCard }[] = [];
  for (const [k, kind] of order.entries()) {
    const cards = groups[kind];
    cards.forEach((card, i) => slots.push({ key: (i + 0.5) / cards.length, tie: k, card }));
  }
  slots.sort((a, b) => a.key - b.key || a.tie - b.tie);
  const out = slots.map((s) => s.card);
  const r = out.findIndex((c) => c.kind === "review");
  if (r > 0) out.unshift(...out.splice(r, 1));
  return out;
}
