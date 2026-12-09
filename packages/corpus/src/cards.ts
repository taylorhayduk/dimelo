// Cards from card specs: what a learner sees, what's right, and what each answer
// is checked for. Single-word cards are built here instantly, from corpus data
// alone. Phrases and sentences come from a card writer (a model, or the fake
// templates in templates.ts), and every written card goes through validateCard
// before anyone sees it, so a bad generation can never put a wrong fact in the ledger.
import { getItem, normalizeAnswer } from "./index.js";
import type { GrammarItem, VocabItem } from "./types.js";

export type Direction = "en-es" | "es-en";
export type Length = "word" | "phrase" | "sentence";

/** One thing an answer is checked for. Same shape as an attempt card's items. */
export interface CardItem {
  itemId: string;
  /** "recognize" for es-en cards; recall / form / agreement / choice for en-es. */
  skill: string;
  /** Normalized text a right answer contains (normalizeAnswer). */
  expect: string;
  /** Other normalized texts that also count, e.g. another English gloss. */
  alternatives?: string[];
}

/** A card ready to show and grade. Stored as the attempt's card snapshot. */
export interface WrittenCard {
  direction: Direction;
  length: Length;
  /** What the learner sees: English for en-es, Spanish for es-en. */
  prompt: string;
  /** One right answer, shown after a miss. */
  reference: string;
  hint?: string;
  items: CardItem[];
}

/** The part of a card spec that writing and checking a card needs. */
export interface SpecLike {
  direction: Direction;
  length: Length;
  targets: string[];
}

/** The skill a fact gets for this item in this direction. */
export function skillFor(item: VocabItem | GrammarItem, direction: Direction): string {
  if (direction === "es-en") return "recognize";
  return item.type === "vocab" ? "recall" : item.skills[0];
}

/** "to eat (food)" -> "eat"; "the house" -> "house". What an English answer must contain. */
export function glossCore(gloss: string): string {
  const bare = gloss.replace(/\([^)]*\)/g, " ");
  return normalizeAnswer(bare.replace(/^\s*(to|the|a|an)\s+/i, "")) || normalizeAnswer(bare) || normalizeAnswer(gloss);
}

const STRESSED_A = new Set(["agua", "alma", "arma", "área", "aula", "ala", "águila", "hambre", "hacha", "ancla", "habla", "haba", "alga", "aspa", "asma"]);

/** "casa" -> "la casa". Plural-only nouns get los/las. Unknown gender: the bare word. */
export function withArticle(v: VocabItem): string {
  const g = v.gender ?? "";
  if (v.pos !== "noun" || !/^[mf]/.test(g)) return v.lemma;
  const plural = /^[mf]-p$/.test(g);
  if (g[0] === "f" && !plural && STRESSED_A.has(v.lemma)) return `el ${v.lemma}`;
  return `${g[0] === "m" ? (plural ? "los" : "el") : plural ? "las" : "la"} ${v.lemma}`;
}

/**
 * A single-word card (or, for a grammar point, its own example sentence), built
 * from corpus data in no time. Also the fallback when a written card is rejected.
 */
export function wordCard(itemId: string, direction: Direction): WrittenCard | undefined {
  const item = getItem(itemId);
  if (!item) return undefined;
  const skill = skillFor(item, direction);
  if (item.type === "vocab") {
    if (direction === "en-es") {
      // Gender stays out of the hint: getting it right is part of the answer.
      return {
        direction, length: "word", prompt: item.en[0], reference: item.lemma,
        hint: item.ambiguousWith.length ? item.pos : undefined,
        items: [{ itemId, skill, expect: normalizeAnswer(item.lemma) }],
      };
    }
    const [first, ...rest] = item.en.map(glossCore).filter(Boolean);
    return {
      direction, length: "word", prompt: withArticle(item), reference: item.en[0],
      items: [{ itemId, skill, expect: first ?? normalizeAnswer(item.en[0]), ...(rest.length ? { alternatives: rest.slice(0, 4) } : {}) }],
    };
  }
  const ex = item.examples[0];
  const es = ex?.es ?? item.rule;
  const en = ex?.en ?? item.title;
  return direction === "en-es"
    ? { direction, length: "sentence", prompt: en, reference: es, hint: item.title, items: [{ itemId, skill, expect: normalizeAnswer(es) }] }
    : { direction, length: "sentence", prompt: es, reference: en, hint: item.title, items: [{ itemId, skill, expect: normalizeAnswer(en) }] };
}

/**
 * Why a written card can't be used, or null if it can. Strict, because a bad card
 * means wrong facts: every target is tested, every item is a real corpus item with
 * a skill it has, and every expected form is actually in the right answer.
 */
export function validateCard(spec: SpecLike, card: WrittenCard): string | null {
  if (card.direction !== spec.direction) return `direction ${card.direction}, spec asked ${spec.direction}`;
  for (const [k, v] of [["prompt", card.prompt], ["reference", card.reference]] as const) {
    if (typeof v !== "string" || !v.trim()) return `empty ${k}`;
    if (v.length > 300) return `${k} is too long`;
  }
  if (!Array.isArray(card.items) || card.items.length === 0) return "no items";
  if (card.items.length > 8) return "too many items";
  const answer = ` ${normalizeAnswer(card.reference)} `;
  const seen = new Set<string>();
  for (const it of card.items) {
    const item = getItem(it.itemId);
    if (!item) return `unknown item ${JSON.stringify(it.itemId)}`;
    const key = `${it.itemId}|${it.skill}`;
    if (seen.has(key)) return `${it.itemId} listed twice`;
    seen.add(key);
    const allowed = spec.direction === "es-en" ? ["recognize"] : item.type === "vocab" ? ["recall"] : item.skills;
    if (!allowed.includes(it.skill)) return `${it.itemId} can't be tested for ${it.skill} in ${spec.direction}`;
    if (!it.expect || normalizeAnswer(it.expect) !== it.expect) return `${it.itemId}: expect must be normalized text`;
    if (!answer.includes(` ${it.expect} `)) return `${it.itemId}: "${it.expect}" isn't in the answer "${card.reference}"`;
  }
  for (const t of spec.targets) if (!card.items.some((i) => i.itemId === t)) return `target ${t} isn't tested`;
  return null;
}

/** A written card as stored and snapshotted on attempts: the card plus who wrote it and why it was picked. */
export interface CardRecord extends WrittenCard {
  /** The scheduler's kind (review, learn, probe, grammar, drill): what attempts call `why`. */
  why: string;
  /** The scheduler's full reason, for "Why this card?". */
  reason?: unknown;
  writer: string;
  level?: string;
}

export function cardRecord(card: WrittenCard, spec: { kind: string; why?: unknown; targets: string[] }, writer: string): CardRecord {
  return { ...card, why: spec.kind, reason: spec.why, writer, level: getItem(spec.targets[0])?.level };
}
