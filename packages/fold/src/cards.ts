// What each card in a round should test, as data: a card spec. One spec format
// covers every kind of practice, so there's one card writer, not one per mode:
//
//   targets    the item ids the card must test (a word; a word and a grammar
//              point; a verb and a tense), picked by the scheduler
//   direction  en-es (say it in Spanish: producing) or es-en (understand it:
//              recognizing, recorded as its own skill and kept out of mastery)
//   length     word, phrase or sentence, from how well you know the target, so a
//              card gets harder as the word gets easier (desirable difficulty)
//
// The writer (instant templates for single words, a model for the rest) turns a
// spec into a prompt, an answer and the items it tests; the grader checks each.
import { ACTIVE, foldMastery, levelOf, type MasteryState } from "./mastery.js";
import { schedule, type CardKind, type PlannedCard, type SchedCorpus, type Why } from "./schedule.js";
import type { SchedFact } from "./spacing.js";

export type Direction = "en-es" | "es-en";
export type Length = "word" | "phrase" | "sentence";

export type DrillWhy = { kind: "drill"; grammar: string; verbLevel: number };

export interface CardSpec {
  /** Order in the round, 0-based. Also the spec's key when a batch is written. */
  position: number;
  kind: CardKind | "drill";
  direction: Direction;
  length: Length;
  /** Item ids the card must test. The first is the one the scheduler picked. */
  targets: string[];
  why: Why | DrillWhy;
}

export interface RoundSettings {
  /** "both" alternates, but probes and new words are always asked en-es. */
  direction: Direction | "both";
  /** mix: the scheduler's blend. weak: only what you've got wrong. drill: one tense, many verbs. */
  focus: "mix" | "weak" | "drill";
  /** For focus "drill": the grammar item to drill (a tense or mood). */
  drill?: string;
  size?: number;
}

/** What card planning needs to know about the corpus, beyond the scheduler's view. */
export interface CardCorpus extends SchedCorpus {
  vocab: readonly (SchedCorpus["vocab"][number] & { pos?: string })[];
}

export const ROUND = {
  size: 20,
  /** Mastery level at which a word moves from single-word cards to phrases, and then to sentences. */
  phraseAt: 2,
  sentenceAt: ACTIVE,
  /** How many grammar points a round's sentences rotate through. */
  partners: 4,
  /** Minutes an item rests after you're asked it, so the next round brings other items. */
  cooldownMinutes: 20,
} as const;

/** An item you were asked recently, from the attempts inbox. */
export interface RecentItem {
  itemId: string;
  /** When it was asked (ms or Date). */
  at: Date | number;
  /** False while the answer waits for grading (or grading failed): the facts don't know about it yet. */
  graded: boolean;
}

/** The round's specs, plus the scheduler's plan when there is one (not for drills). */
export interface PlanOptions {
  /** Which verbs the configured writer can drill in a tense. Default: all. The keyless writer only conjugates regular verbs. */
  canDrill?: (verbId: string, grammarId: string) => boolean;
  /**
   * Items you were just asked. Planning reads only facts, and facts arrive when an
   * answer is graded, so without this a new round would ask the same items again.
   * Ungraded items are always left out; anything asked in the last
   * ROUND.cooldownMinutes rests too, unless that would leave a weak-spots round empty.
   */
  recent?: readonly RecentItem[];
}

/** The items to rest: ungraded ones, and everything asked within the cooldown. */
export function restingItems(recent: readonly RecentItem[], now: number): { ungraded: Set<string>; cooling: Set<string> } {
  const since = now - ROUND.cooldownMinutes * 60_000;
  const ungraded = new Set<string>();
  const cooling = new Set<string>();
  for (const r of recent) {
    const at = r.at instanceof Date ? r.at.getTime() : r.at;
    if (!r.graded) ungraded.add(r.itemId);
    if (at >= since) cooling.add(r.itemId);
  }
  return { ungraded, cooling };
}

export function planRound(corpus: CardCorpus, facts: readonly SchedFact[], now: Date | number, settings: RoundSettings, opts: PlanOptions = {}) {
  const size = Math.min(Math.max(settings.size ?? ROUND.size, 1), 50);
  const t = now instanceof Date ? now.getTime() : now;
  const mastery = foldMastery(facts.filter((f) => new Date(f.createdAt).getTime() <= t));
  const { ungraded, cooling } = restingItems(opts.recent ?? [], t);
  const resting = new Set([...ungraded, ...cooling]);
  if (settings.focus === "drill") {
    if (!settings.drill || !corpus.grammar.some((g) => g.id === settings.drill)) throw new RangeError(`Unknown drill ${JSON.stringify(settings.drill)}`);
    return { specs: drillSpecs(corpus, mastery, settings.drill, size, settings.direction, opts.canDrill, resting), plan: null };
  }
  const focus = settings.focus === "weak" ? "weak" : "mix";
  let plan = schedule(corpus, facts, now, { size, focus, exclude: resting });
  // Weak spots is only what you got wrong: rather than an empty round, let the cooling ones back in.
  if (focus === "weak" && !plan.cards.length && cooling.size) plan = schedule(corpus, facts, now, { size, focus, exclude: ungraded });
  const partners = grammarPartners(corpus, mastery);
  const grammarIds = new Set(corpus.grammar.map((g) => g.id));
  let alt = 0;
  const specs = plan.cards.map((card, position): CardSpec => {
    const length = grammarIds.has(card.itemId) ? "sentence" : lengthFor(card, mastery);
    const isNew = card.kind === "probe" || levelOf(mastery, card.itemId) === 0;
    const direction: Direction = settings.direction === "both" ? (isNew ? "en-es" : alt++ % 2 ? "es-en" : "en-es") : settings.direction;
    const targets = [card.itemId];
    if (length === "sentence" && !grammarIds.has(card.itemId) && partners.length) targets.push(partners[position % partners.length]);
    return { position, kind: card.kind, direction, length, targets, why: card.why };
  });
  return { specs, plan };
}

/**
 * Single words while a word is new to you, then phrases, then sentences. Probes
 * stay single words: they measure. (Grammar points are always sentences.)
 */
export function lengthFor(card: PlannedCard, mastery: MasteryState): Length {
  if (card.kind === "probe") return "word";
  if (card.kind === "grammar") return "sentence";
  const level = levelOf(mastery, card.itemId);
  if (level >= ROUND.sentenceAt) return "sentence";
  if (level >= ROUND.phraseAt) return "phrase";
  return "word";
}

/**
 * Grammar a sentence can lean on: points you've met but not mastered (weakest
 * first), else the first points the curriculum unlocks. Never a locked point.
 */
export function grammarPartners(corpus: SchedCorpus, mastery: MasteryState): string[] {
  const known = (id: string) => levelOf(mastery, id) >= ACTIVE;
  const unlocked = corpus.grammar.filter((g) => g.prerequisites.every(known));
  const met = unlocked
    .map((g, i) => ({ id: g.id, level: levelOf(mastery, g.id), i }))
    .filter((g) => g.level > 0 && g.level < 6)
    .sort((a, b) => a.level - b.level || a.i - b.i);
  const pick = met.length ? met : unlocked.filter((g) => levelOf(mastery, g.id) === 0).map((g, i) => ({ id: g.id, level: 0, i }));
  return pick.slice(0, ROUND.partners).map((g) => g.id);
}

/**
 * One tense, many verbs. Verbs you can already produce come first (most frequent
 * first), so the work is the form, not the word; then verbs you're learning; then
 * the most frequent verbs you haven't met.
 */
export function drillSpecs(
  corpus: CardCorpus, mastery: MasteryState, grammar: string, size: number, direction: Direction | "both",
  canDrill: (verbId: string, grammarId: string) => boolean = () => true,
  resting: ReadonlySet<string> = new Set(),
): CardSpec[] {
  const verbs = corpus.vocab.filter((v) => v.pos === "verb" && canDrill(v.id, grammar)).sort((a, b) => a.rank - b.rank);
  const tier = (id: string) => {
    const l = levelOf(mastery, id);
    return l >= ACTIVE ? 0 : l > 0 ? 1 : 2;
  };
  // Verbs you were just drilled on go last, so the next round brings other verbs.
  const rest = (id: string) => (resting.has(id) ? 1 : 0);
  const picked = [...verbs].sort((a, b) => rest(a.id) - rest(b.id) || tier(a.id) - tier(b.id) || a.rank - b.rank).slice(0, size);
  return picked.map((v, position) => ({
    position, kind: "drill", length: "phrase", targets: [v.id, grammar],
    direction: direction === "both" ? (position % 2 ? "es-en" : "en-es") : direction,
    why: { kind: "drill", grammar, verbLevel: levelOf(mastery, v.id) },
  }));
}
