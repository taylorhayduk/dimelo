import { pickEnglish } from "./parse.js";
import type { BuildConfig, Curation, DictEntry, FrequencyRow, PartOfSpeech, VocabItem } from "./types.js";

/** Source POS tags (Wiktionary style) to the part-of-speech names the corpus uses. */
export const POS_NAMES: Record<string, PartOfSpeech> = {
  n: "noun",
  v: "verb",
  adj: "adjective",
  adv: "adverb",
  pron: "pronoun",
  determiner: "determiner",
  prep: "preposition",
  conj: "conjunction",
  interj: "interjection",
};

export const DEFAULT_CONFIG: BuildConfig = {
  size: 150,
  allowedPos: ["n", "v", "adj", "adv"],
  maxForms: 8,
  minFormShare: 0.01,
};

export interface BuildReport {
  items: VocabItem[];
  /** Candidates skipped on the way to `size`, with why. Printed by the script. */
  skipped: { key: string; reason: string }[];
}

/**
 * Pure and deterministic: same inputs, byte-identical output.
 * Walks lemmas from most to least frequent and keeps the first `size` that have an
 * allowed part of speech, are not excluded, and have a usable English prompt.
 */
export function buildCorpus(
  rows: FrequencyRow[],
  dict: Map<string, DictEntry>,
  curation: Curation,
  config: BuildConfig = DEFAULT_CONFIG,
): BuildReport {
  const sorted = [...rows].sort((a, b) => b.count - a.count || a.lemma.localeCompare(b.lemma, "es"));
  const skipped: BuildReport["skipped"] = [];
  const picked: { row: FrequencyRow; en: string[]; gender?: string }[] = [];
  const seen = new Set<string>();

  for (const row of sorted) {
    if (picked.length >= config.size) break;
    const key = `${row.lemma}/${row.pos}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const forced = key in curation.include && row.pos in POS_NAMES;
    if (!forced && !config.allowedPos.includes(row.pos)) continue;
    if (!forced && row.flags.length > 0) {
      skipped.push({ key, reason: `flagged ${row.flags.join(",")}` });
      continue;
    }
    if (key in curation.exclude) {
      skipped.push({ key, reason: `curation: ${curation.exclude[key]}` });
      continue;
    }
    const entry = dict.get(key);
    const en = curation.glossOverrides[key]?.en ?? (entry ? pickEnglish(entry) : []);
    if (en.length === 0) {
      skipped.push({ key, reason: entry ? "no usable English gloss" : "not in dictionary" });
      continue;
    }
    picked.push({ row, en, gender: entry?.gender });
  }

  if (picked.length < config.size) {
    throw new Error(`Only found ${picked.length} usable lemmas, wanted ${config.size}`);
  }

  const logs = picked.map((p) => Math.log(p.row.count));
  const hi = Math.max(...logs);
  const lo = Math.min(...logs);

  const items: VocabItem[] = picked.map((p, i) => ({
    id: vocabId(p.row.lemma, POS_NAMES[p.row.pos]),
    type: "vocab",
    lemma: p.row.lemma,
    pos: POS_NAMES[p.row.pos],
    ...(p.gender && p.row.pos === "n" ? { gender: p.gender } : {}),
    en: p.en,
    ambiguousWith: [],
    rank: i + 1,
    priority: hi === lo ? 100 : Math.round(1 + (99 * (logs[i] - lo)) / (hi - lo)),
    prerequisites: [],
    forms: p.row.forms
      .filter((f) => f.count / p.row.count >= config.minFormShare && f.form !== p.row.lemma)
      // The source folds gendered pairs into one lemma (padre counts madre, papá counts mamá).
      // Those are different English words, so keep only noun forms that share the lemma's start.
      .filter((f) => p.row.pos !== "n" || f.form.slice(0, 2) === p.row.lemma.slice(0, 2))
      .slice(0, config.maxForms)
      .map((f) => f.form),
  }));

  markAmbiguous(items);
  return { items, skipped };
}

/**
 * "es:vocab:casa:noun": <corpus>:<kind>:<key>:<disambiguator>. POS is part of the id
 * because some lemmas are both, e.g. claro the adjective and the adverb.
 */
export function vocabId(lemma: string, pos: string): string {
  return `es:vocab:${lemma}:${pos}`;
}

/** Two items clash when they share any English prompt ("to be" for ser and estar). */
function markAmbiguous(items: VocabItem[]): void {
  const byPrompt = new Map<string, string[]>();
  for (const item of items) {
    for (const en of item.en) {
      const k = en.toLowerCase();
      byPrompt.set(k, [...(byPrompt.get(k) ?? []), item.id]);
    }
  }
  for (const item of items) {
    const others = new Set<string>();
    for (const en of item.en) {
      for (const id of byPrompt.get(en.toLowerCase()) ?? []) if (id !== item.id) others.add(id);
    }
    item.ambiguousWith = [...others].sort();
  }
}

/** Stable JSON: fixed key order comes from object construction above; 2-space indent, trailing newline. */
export function serialize(items: VocabItem[], meta: Record<string, unknown>): string {
  return JSON.stringify({ ...meta, count: items.length, items }, null, 2) + "\n";
}
