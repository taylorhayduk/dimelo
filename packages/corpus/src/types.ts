/** CEFR levels the corpus covers. C2 is out of scope for now. */
export const LEVELS = ["A1", "A2", "B1", "B2", "C1"] as const;
export type Level = (typeof LEVELS)[number];

export type PartOfSpeech =
  | "noun"
  | "verb"
  | "adjective"
  | "adverb"
  | "pronoun"
  | "determiner"
  | "article"
  | "numeral"
  | "preposition"
  | "conjunction"
  | "particle"
  | "classifier"
  | "interjection";

/**
 * What every source adapter produces: one lemma with its total frequency, summed over
 * the word forms that were folded into it. POS is already mapped to our names.
 */
export interface LemmaRow {
  lemma: string;
  pos: PartOfSpeech;
  count: number;
  /** Adapter-specific warnings, e.g. "DUPLICATE". A flagged row is skipped unless curation includes it. */
  flags: string[];
  /** Word forms seen in the frequency source, most frequent first. */
  forms: { form: string; count: number }[];
}

/** One sense of a dictionary entry. */
export interface Sense {
  gloss: string;
  qualifiers: string[];
}

/** Dictionary data for one (lemma, POS) pair, keyed `${lemma}/${pos}`. */
export interface DictEntry {
  lemma: string;
  pos: PartOfSpeech;
  senses: Sense[];
  gender?: string;
  /** Romanization when the script isn't Latin: pinyin for Mandarin, transliteration for Arabic. */
  romanization?: string;
  /** Fully written form when everyday spelling drops marks, e.g. vowelled Arabic. */
  canonical?: string;
  /** Root, for root-and-pattern languages such as Arabic. */
  root?: string;
}

/** Hand-curated fixes, committed per language in curation.json. Keys are "lemma/pos". Every entry has a reason. */
export interface Curation {
  exclude: Record<string, string>;
  glossOverrides: Record<string, { en: string[]; reason: string }>;
  include: Record<string, string>;
}

/** A pinned download. The generator refuses a file whose SHA-256 differs. */
export interface Source {
  url: string;
  sha256: string;
  license: string;
}

/** How a corpus's vocab file is generated. Lives under "build.vocab" in corpus.json. */
export interface VocabBuild {
  adapter: "doozan" | "kaikki";
  sources: Record<string, Source>;
  /** Highest frequency rank (1-based, after filtering) that belongs to each level. Cumulative. */
  levels: Record<Level, number>;
  allowedPos: PartOfSpeech[];
  maxForms: number;
  minFormShare: number;
  /** Adapter flags that disqualify a lemma unless curation includes it. */
  skipFlags?: string[];
  /** Strip combining marks when matching word forms to dictionary entries (Arabic harakat). */
  foldDiacritics?: boolean;
}

/**
 * data/<corpus>/corpus.json: what the corpus is (kinds, skills, error categories, files)
 * and how it's built. The generator is the same for every language; only this file,
 * curation.json and the adapter choice differ.
 */
export interface CorpusManifest {
  id: string;
  version: number;
  title: string;
  /** BCP 47 code of the language being learned (also used for sorting), and of the prompts. */
  language: string;
  promptLanguage: string;
  levels: Level[];
  kinds: string[];
  skills: string[];
  /** Error tags look like <corpus>:<category>:<detail>, e.g. es:gender:adj-agreement. */
  errorCategories: string[];
  files: Record<string, string>;
  build?: { vocab?: VocabBuild };
}

/** A vocab item as committed to data/<corpus>/vocab.v<N>.json. Loaded in code; never stored in Postgres. */
export interface VocabItem {
  /** `${corpus}:vocab:${lemma}:${pos}`, e.g. "es:vocab:casa:noun". */
  id: string;
  type: "vocab";
  lemma: string;
  pos: PartOfSpeech;
  level: Level;
  /** English prompts, best first. The card shows en[0]. */
  en: string[];
  gender?: string;
  romanization?: string;
  canonical?: string;
  root?: string;
  /** Other items that share an English prompt, so card generation must add context. */
  ambiguousWith: string[];
  rank: number;
  /** 1 to 100, from log frequency. Higher means study sooner. */
  priority: number;
  prerequisites: string[];
  /** Common inflected forms, for matching answers. */
  forms: string[];
}

/** A grammar point as committed to data/<corpus>/gram.v<N>.json. Written by hand, reviewed, never generated at build time. */
export interface GrammarItem {
  /** `${corpus}:gram:${slug}`, e.g. "es:gram:ser-identity". */
  id: string;
  type: "gram";
  level: Level;
  title: string;
  /** One plain-English line, no grammar jargon beyond the title. */
  rule: string;
  examples: { es: string; en: string }[];
  /** Grammar or vocab ids to learn first. */
  prerequisites: string[];
  /** Skills from corpus.json that this point exercises. */
  skills: string[];
  /** Error tags the grader may use for this point: <corpus>:<category>:<detail>. */
  errorTags: string[];
  /** Where the point sits in the reference curriculum, e.g. "PCIC Gramática: El verbo". */
  refs: string[];
}

export type Item = VocabItem | GrammarItem;

/** One item a placement sentence tests, and the accent-free text a correct answer contains. */
export interface PlacementCheck {
  itemId: string;
  skill: string;
  /** Lower-case, accents stripped (see normalizeAnswer). A correct answer contains it. */
  expect: string;
}

/** One step of the first-run placement: English to say in the target language. */
export interface PlacementSentence {
  /** `${corpus}:placement:NN`, in the order shown. */
  id: string;
  /** Single words first, then short phrases, then full sentences. Each stage climbs A1 to C1. */
  stage: "word" | "phrase" | "sentence";
  level: Level;
  /** What the learner sees. */
  en: string;
  /** One correct answer. Never shown during the placement. */
  es: string;
  items: PlacementCheck[];
}

/** data/<corpus>/placement.v<N>.json: words, then phrases, then sentences, getting harder. */
export interface PlacementSet {
  corpus: string;
  version: number;
  title: string;
  sentences: PlacementSentence[];
}
