/** One row of doozan/spanish_data frequency.csv: a lemma with its summed word-form counts. */
export interface FrequencyRow {
  count: number;
  lemma: string;
  pos: string;
  flags: string[];
  /** Word forms seen in subtitles, most frequent first. */
  forms: { form: string; count: number }[];
}

/** One sense line from the Wiktionary-derived es-en.data file. */
export interface Sense {
  gloss: string;
  qualifiers: string[];
}

/** All senses for one (lemma, part of speech) pair. */
export interface DictEntry {
  lemma: string;
  pos: string;
  gender?: string;
  senses: Sense[];
}

/** Hand-curated fixes, committed in data/es/curation.json. Every entry carries a reason. */
export interface Curation {
  /** Lemmas to drop, keyed "lemma/pos", with why. */
  exclude: Record<string, string>;
  /** Replacement English prompts, keyed "lemma/pos". */
  glossOverrides: Record<string, { en: string[]; reason: string }>;
  /** Extra lemmas to force in (e.g. function words worth drilling), keyed "lemma/pos". */
  include: Record<string, string>;
}

export interface BuildConfig {
  size: number;
  allowedPos: string[];
  maxForms: number;
  /** Drop word forms rarer than this share of the lemma's total count. */
  minFormShare: number;
}

export type PartOfSpeech = "noun" | "verb" | "adjective" | "adverb" | "pronoun" | "determiner" | "preposition" | "conjunction" | "interjection";

/** A vocab item as it is committed to data/es/vocab.v1.json. Loaded in code; never stored in Postgres. */
export interface VocabItem {
  id: string;
  type: "vocab";
  lemma: string;
  pos: PartOfSpeech;
  gender?: string;
  /** English prompts, best first. The card shows en[0]. */
  en: string[];
  /** Other items that share an English prompt, so card generation must add context. */
  ambiguousWith: string[];
  rank: number;
  /** 1 to 100, from log subtitle frequency. Higher means study sooner. */
  priority: number;
  prerequisites: string[];
  /** Common inflected forms, for matching answers. */
  forms: string[];
}
