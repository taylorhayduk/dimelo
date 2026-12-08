// Corpora live in code, not in Postgres. Each language is a folder under data/
// with a corpus.json manifest (kinds, skills, error categories) and item files.
// The facts table stores ids and skills as text, and this module validates them.
import { createRequire } from "node:module";
import type { CorpusManifest, GrammarItem, Item, Level, PlacementSentence, PlacementSet, VocabItem } from "./types.js";
import { LEVELS } from "./types.js";

export type { CorpusManifest, GrammarItem, Item, Level, PartOfSpeech, PlacementCheck, PlacementSentence, PlacementSet, VocabItem } from "./types.js";
export { LEVELS } from "./types.js";

export interface Corpus {
  manifest: CorpusManifest;
  vocab: readonly VocabItem[];
  /** Grammar points in curriculum order (by level, then as written). Empty if the corpus has none yet. */
  grammar: readonly GrammarItem[];
  /** The first-run placement sentences, easiest first. Undefined if the corpus has none yet. */
  placement?: PlacementSet;
}

// createRequire rather than an import attribute or import.meta.resolve, so it loads
// the same way under tsx, Node and Vitest.
const load = createRequire(import.meta.url);

function loadCorpus(id: string): Corpus {
  const manifest: CorpusManifest = load(`../data/${id}/corpus.json`);
  const file: { items: VocabItem[] } = load(`../data/${id}/${manifest.files.vocab}`);
  const vocab = Object.freeze(
    [...file.items].sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id)),
  );
  const gram: { items: GrammarItem[] } = manifest.files.gram ? load(`../data/${id}/${manifest.files.gram}`) : { items: [] };
  const placement: PlacementSet | undefined = manifest.files.placement ? load(`../data/${id}/${manifest.files.placement}`) : undefined;
  return { manifest, vocab, grammar: Object.freeze([...gram.items]), placement };
}

/** Every corpus shipped in this package, by id. Add a language by adding a folder and a line here. */
export const corpora: Readonly<Record<string, Corpus>> = Object.freeze({
  es: loadCorpus("es"),
});

/** The corpus the app drills today. */
export const DEFAULT_CORPUS = "es";
export const corpusVersion = corpora[DEFAULT_CORPUS].manifest.version;
/** Spanish vocab, highest priority first. */
export const vocab = corpora[DEFAULT_CORPUS].vocab;

/** Spanish grammar points, A1 first. */
export const grammar = corpora[DEFAULT_CORPUS].grammar;

const items = new Map<string, Item>();
for (const c of Object.values(corpora)) for (const i of [...c.vocab, ...c.grammar]) items.set(i.id, i);

/** "es:vocab:casa:noun" -> "es" */
export function corpusOf(itemId: string): string {
  return itemId.split(":", 1)[0];
}

export function getItem(id: string): Item | undefined {
  return items.get(id);
}

export function isItemId(id: unknown): id is string {
  return typeof id === "string" && items.has(id);
}

/** A fact as the corpus sees it: what was practised, not who or when. */
export interface FactShape {
  itemId: string;
  skill: string;
  errorTags?: string[];
  slot?: number | null;
  features?: Record<string, string> | null;
  confusedWith?: string | null;
  confidence?: number | null;
}

/** Why this fact doesn't fit the corpus, or null if it does. */
export function validateFact(f: FactShape): string | null {
  if (!isItemId(f.itemId)) return `Unknown item id: ${JSON.stringify(f.itemId)}`;
  const { manifest } = corpora[corpusOf(f.itemId)];
  if (!manifest.skills.includes(f.skill)) {
    return `Unknown skill ${JSON.stringify(f.skill)} for corpus ${manifest.id} (expected one of ${manifest.skills.join(", ")})`;
  }
  for (const tag of f.errorTags ?? []) {
    const [corpus, category, detail] = tag.split(":");
    if (corpus !== manifest.id || !manifest.errorCategories.includes(category) || !detail) {
      return `Bad error tag ${JSON.stringify(tag)}: expected ${manifest.id}:<category>:<detail> with category one of ${manifest.errorCategories.join(", ")}`;
    }
  }
  if (f.confusedWith != null) {
    if (!isItemId(f.confusedWith)) return `Unknown confusedWith item id: ${JSON.stringify(f.confusedWith)}`;
    if (f.confusedWith === f.itemId) return "confusedWith can't be the fact's own item";
  }
  if (f.slot != null && !(Number.isInteger(f.slot) && f.slot >= 0 && f.slot < 32768)) return `Bad slot ${f.slot}: expected a small non-negative integer`;
  if (f.confidence != null && !(f.confidence >= 0 && f.confidence <= 1)) return `Bad confidence ${f.confidence}: expected 0..1`;
  if (f.features != null) {
    if (typeof f.features !== "object" || Array.isArray(f.features)) return "features must be an object of strings";
    for (const [k, v] of Object.entries(f.features)) {
      if (!/^[A-Z][A-Za-z\[\]]*$/.test(k) || typeof v !== "string" || !v) {
        return `Bad feature ${JSON.stringify(k)}=${JSON.stringify(v)}: expected Universal Dependencies style, e.g. Tense=Imp`;
      }
    }
  }
  return null;
}

/** What a card shows: the English to say in the target language, plus a hint when English alone is ambiguous. */
export interface CardPrompt {
  itemId: string;
  /** English the learner translates out loud. */
  prompt: string;
  hint?: string;
  /** What a correct answer looks like, for the "whoops" notice and the review. */
  answer: string;
}

/**
 * The plain prompt for an item, no LLM: a vocab item's first English gloss, or a
 * grammar point's first example. The nightly generateCards run can replace these
 * with model-written sentences later; the scheduler doesn't care.
 */
export function cardPrompt(itemId: string): CardPrompt | undefined {
  const item = getItem(itemId);
  if (!item) return undefined;
  if (item.type === "vocab") {
    // Gender stays out of the hint: getting it right is part of the answer.
    return { itemId, prompt: item.en[0], hint: item.ambiguousWith.length ? item.pos : undefined, answer: item.lemma };
  }
  const ex = item.examples[0];
  return { itemId, prompt: ex?.en ?? item.title, hint: item.title, answer: ex?.es ?? item.rule };
}

/**
 * Lower-case, strip accents and punctuation, squash spaces: how answers and
 * placement `expect` strings are compared. Lenient on purpose, because a speech
 * transcript's accents and punctuation say nothing about what the learner said.
 */
export function normalizeAnswer(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** Self-rated levels offered on the first screen. C2 is offered even though the corpus stops at C1. */
export const SELF_LEVELS = [...LEVELS, "C2"] as const;
export type SelfLevel = (typeof SELF_LEVELS)[number];

/** The most sentences one placement shows. */
export const PLACEMENT_MAX = 25;

/**
 * The sentences to show someone who rates themselves `self`: start one level
 * below it (so the first answers feel easy) and climb from there, at most
 * PLACEMENT_MAX. C2 starts at B2, the same as C1.
 */
export function placementPlan(self: SelfLevel, corpus = DEFAULT_CORPUS): PlacementSentence[] {
  const set = corpora[corpus]?.placement;
  if (!set) return [];
  const i = LEVELS.indexOf(self as Level);
  const rated = i === -1 ? LEVELS.length - 1 : i; // C2 counts as C1
  const start = LEVELS[Math.max(rated - 1, 0)];
  const first = set.sentences.findIndex((s) => LEVELS.indexOf(s.level) >= LEVELS.indexOf(start));
  return set.sentences.slice(Math.max(first, 0), Math.max(first, 0) + PLACEMENT_MAX);
}

/** A placement sentence by id, e.g. "es:placement:07". */
export function getPlacementSentence(id: string): PlacementSentence | undefined {
  return corpora[corpusOf(id)]?.placement?.sentences.find((s) => s.id === id);
}
