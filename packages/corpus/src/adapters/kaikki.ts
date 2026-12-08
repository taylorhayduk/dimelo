// Adapter for any language: word-form frequencies from hermitdave/FrequencyWords
// (OpenSubtitles, ~60 languages) plus a kaikki.org Wiktextract JSONL dump for the
// language (lemmas, senses, form-of links, romanization, roots). Both CC BY-SA.
//
// Word forms are folded into lemmas through Wiktionary itself: "casas" is listed as a
// form of "casa", "fue" as a form of both "ser" and "ir".
import type { DictEntry, LemmaRow, PartOfSpeech, Sense } from "../types.js";

/** Wiktextract POS names to ours. Names, affixes, characters and phrases are dropped. */
export const KAIKKI_POS: Record<string, PartOfSpeech> = {
  noun: "noun",
  verb: "verb",
  adj: "adjective",
  adv: "adverb",
  pron: "pronoun",
  det: "determiner",
  article: "article",
  num: "numeral",
  prep: "preposition",
  postp: "preposition",
  conj: "conjunction",
  particle: "particle",
  classifier: "classifier",
  intj: "interjection",
};

/** The subset of a Wiktextract line that we read. */
interface KaikkiLine {
  word: string;
  pos: string;
  senses?: { glosses?: string[]; tags?: string[]; raw_tags?: string[]; form_of?: { word: string }[]; alt_of?: { word: string }[] }[];
  forms?: { form: string; tags?: string[] }[];
  sounds?: { zh_pron?: string; tags?: string[] }[];
  etymology_templates?: { name: string; args?: Record<string, string> }[];
}

export interface KaikkiData {
  dict: Map<string, DictEntry>;
  /** Folded word form -> keys ("lemma/pos") of lemmas it's an inflection of. */
  formOf: Map<string, Set<string>>;
  /** Folded lemma -> keys of its entries, one per POS. */
  lemmas: Map<string, Set<string>>;
}

export function folder(foldDiacritics = false): (s: string) => string {
  return foldDiacritics ? (s) => s.normalize("NFD").replace(/\p{M}/gu, "").normalize("NFC").toLowerCase() : (s) => s.toLowerCase();
}

const SKIP_FORM_TAGS = new Set(["romanization", "canonical", "table-tags", "inflection-template", "class"]);

/** Parse a kaikki.org per-language JSONL dump. */
export function parseKaikki(text: string, fold: (s: string) => string = folder()): KaikkiData {
  const dict = new Map<string, DictEntry>();
  const formOf = new Map<string, Set<string>>();
  const lemmas = new Map<string, Set<string>>();
  const add = (m: Map<string, Set<string>>, k: string, v: string) => (m.get(k) ?? m.set(k, new Set()).get(k)!).add(v);

  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    const e = JSON.parse(line) as KaikkiLine;
    const pos = KAIKKI_POS[e.pos];
    if (!pos) continue;

    // Form-of senses point at a lemma; record them whatever else the entry holds.
    for (const s of e.senses ?? []) {
      for (const target of [...(s.form_of ?? []), ...(s.alt_of ?? [])]) add(formOf, fold(e.word), `${target.word}/${pos}`);
    }

    const senses: Sense[] = (e.senses ?? [])
      .filter((s) => !s.form_of && !s.alt_of && s.glosses?.length)
      .map((s) => ({ gloss: s.glosses!.at(-1)!, qualifiers: [...(s.tags ?? []), ...(s.raw_tags ?? [])] }));
    if (senses.length === 0) continue;

    const key = `${e.word}/${pos}`;
    const entry = dict.get(key) ?? { lemma: e.word, pos, senses: [] };
    entry.senses.push(...senses);
    const tagged = (t: string) => e.forms?.find((f) => f.tags?.includes(t))?.form;
    entry.romanization ??= tagged("romanization") ?? e.sounds?.find((s) => s.zh_pron && s.tags?.includes("Pinyin"))?.zh_pron;
    entry.canonical ??= tagged("canonical");
    const root = e.etymology_templates?.find((t) => t.name.endsWith("-root"));
    if (root?.args && !entry.root) {
      const radicals = Object.keys(root.args).filter((k) => /^\d+$/.test(k)).sort((a, b) => Number(a) - Number(b)).map((k) => root.args![k]);
      if (radicals.length > 0) entry.root = radicals.join("-");
    }
    if (!entry.gender) {
      const tags = new Set(senses.flatMap((s) => s.qualifiers));
      entry.gender = tags.has("masculine") && tags.has("feminine") ? "mf" : tags.has("masculine") ? "m" : tags.has("feminine") ? "f" : undefined;
      if (!entry.gender) delete entry.gender;
    }
    dict.set(key, entry);
    add(lemmas, fold(e.word), key);
    for (const f of e.forms ?? []) {
      if (f.form !== e.word && !f.tags?.some((t) => SKIP_FORM_TAGS.has(t))) add(formOf, fold(f.form), key);
    }
  }
  return { dict, formOf, lemmas };
}

/** Parse a FrequencyWords list: one "word count" pair per line. */
export function parseFrequencyWords(text: string): { form: string; count: number }[] {
  return text
    .split(/\r?\n/)
    .filter((l) => l.trim())
    .map((l) => {
      const at = l.lastIndexOf(" ");
      return { form: l.slice(0, at), count: Number(l.slice(at + 1)) };
    });
}

/**
 * Fold word-form counts into lemma counts. A form that is itself a lemma counts for
 * that lemma (its entry with the most senses, when it has several POS). Otherwise
 * the count is split evenly across the lemmas Wiktionary says it's a form of.
 * Forms Wiktionary doesn't know are dropped.
 */
export function foldToLemmas(
  freq: { form: string; count: number }[],
  data: KaikkiData,
  fold: (s: string) => string = folder(),
): LemmaRow[] {
  const rows = new Map<string, LemmaRow>();
  const credit = (key: string, form: string, count: number) => {
    const entry = data.dict.get(key);
    if (!entry) return;
    const row = rows.get(key) ?? { lemma: entry.lemma, pos: entry.pos, count: 0, flags: [], forms: [] };
    row.count += count;
    row.forms.push({ form, count });
    rows.set(key, row);
  };
  for (const { form, count } of freq) {
    const f = fold(form);
    const direct = [...(data.lemmas.get(f) ?? [])];
    if (direct.length > 0) {
      const best = direct.sort((a, b) => data.dict.get(b)!.senses.length - data.dict.get(a)!.senses.length || a.localeCompare(b))[0];
      credit(best, form, count);
      continue;
    }
    const targets = [...(data.formOf.get(f) ?? [])].filter((k) => data.dict.has(k)).sort();
    for (const k of targets) credit(k, form, count / targets.length);
  }
  for (const row of rows.values()) {
    row.count = Math.round(row.count);
    row.forms.sort((a, b) => b.count - a.count || a.form.localeCompare(b.form));
    row.forms.forEach((x) => (x.count = Math.round(x.count)));
  }
  return [...rows.values()];
}
