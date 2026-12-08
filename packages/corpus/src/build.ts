import { pickEnglish } from "./gloss.js";
import { LEVELS, type Curation, type DictEntry, type LemmaRow, type Level, type VocabBuild, type VocabItem } from "./types.js";

export interface BuildReport {
  items: VocabItem[];
  /** Candidates skipped on the way to the target size, with why. Printed by the script. */
  skipped: { key: string; reason: string }[];
}

/** Total items a manifest asks for: the top rank of its highest level. */
export function targetSize(levels: VocabBuild["levels"]): number {
  return Math.max(...LEVELS.map((l) => levels[l]));
}

/** The CEFR level of a 1-based rank, from cumulative rank bands. */
export function levelOf(rank: number, levels: VocabBuild["levels"]): Level {
  for (const level of LEVELS) if (rank <= levels[level]) return level;
  throw new Error(`Rank ${rank} is beyond the top level`);
}

/**
 * Pure and deterministic: same inputs, byte-identical output. Language-agnostic:
 * adapters turn each language's sources into LemmaRow[] and DictEntry maps first.
 *
 * Walks lemmas from most to least frequent and keeps the first N that have an allowed
 * part of speech, are not excluded, and have a usable English prompt. Rank decides
 * the CEFR level through the manifest's bands.
 */
export function buildVocab(
  rows: LemmaRow[],
  dict: Map<string, DictEntry>,
  curation: Curation,
  corpus: { id: string; language: string },
  cfg: VocabBuild,
): BuildReport {
  const size = targetSize(cfg.levels);
  const sorted = [...rows].sort((a, b) => b.count - a.count || a.lemma.localeCompare(b.lemma, corpus.language) || a.pos.localeCompare(b.pos));
  const skipped: BuildReport["skipped"] = [];
  const picked: { row: LemmaRow; en: string[]; entry?: DictEntry }[] = [];
  const seen = new Set<string>();

  for (const row of sorted) {
    if (picked.length >= size) break;
    const key = `${row.lemma}/${row.pos}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const forced = key in curation.include;
    if (!forced && !cfg.allowedPos.includes(row.pos)) continue;
    const blocking = row.flags.filter((f) => cfg.skipFlags?.includes(f));
    if (!forced && blocking.length > 0) {
      skipped.push({ key, reason: `flagged ${blocking.join(",")}` });
      continue;
    }
    if (key in curation.exclude) {
      skipped.push({ key, reason: `curation: ${curation.exclude[key]}` });
      continue;
    }
    const entry = dict.get(key);
    const en = curation.glossOverrides[key]?.en ?? (entry ? pickEnglish(entry.senses) : []);
    if (en.length === 0) {
      skipped.push({ key, reason: entry ? "no usable English gloss" : "not in dictionary" });
      continue;
    }
    picked.push({ row, en, entry });
  }

  if (picked.length < size) {
    throw new Error(`Only found ${picked.length} usable lemmas, wanted ${size}`);
  }

  const logs = picked.map((p) => Math.log(Math.max(1, p.row.count)));
  const hi = Math.max(...logs);
  const lo = Math.min(...logs);

  const items: VocabItem[] = picked.map(({ row, en, entry }, i) => ({
    id: vocabId(corpus.id, row.lemma, row.pos),
    type: "vocab",
    lemma: row.lemma,
    pos: row.pos,
    level: levelOf(i + 1, cfg.levels),
    en,
    ...(entry?.gender && row.pos === "noun" ? { gender: entry.gender } : {}),
    ...(entry?.romanization ? { romanization: entry.romanization } : {}),
    ...(entry?.canonical && entry.canonical !== row.lemma ? { canonical: entry.canonical } : {}),
    ...(entry?.root ? { root: entry.root } : {}),
    ambiguousWith: [],
    rank: i + 1,
    priority: hi === lo ? 100 : Math.round(1 + (99 * (logs[i] - lo)) / (hi - lo)),
    prerequisites: [],
    forms: row.forms
      .filter((f) => f.count / row.count >= cfg.minFormShare && f.form !== row.lemma)
      // Sources can fold gendered pairs into one lemma (padre counts madre, papá counts mamá).
      // Those are different English words, so keep only noun forms that share the lemma's start.
      .filter((f) => row.pos !== "noun" || f.form.slice(0, 2) === row.lemma.slice(0, 2))
      .slice(0, cfg.maxForms)
      .map((f) => f.form),
  }));

  markAmbiguous(items);
  return { items, skipped };
}

/** "es:vocab:casa:noun". POS is part of the id because some lemmas are both, e.g. claro the adjective and the adverb. */
export function vocabId(corpus: string, lemma: string, pos: string): string {
  return `${corpus}:vocab:${lemma}:${pos}`;
}

/** Two items clash when they share any English prompt ("there" for ahí and allí). */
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

/**
 * Stable JSON with one item per line: a corpus of thousands of items stays small,
 * and a regenerate shows up in git as one changed line per changed item.
 */
export function serialize(items: VocabItem[], meta: Record<string, unknown>): string {
  const head = JSON.stringify({ ...meta, count: items.length }, null, 2).slice(0, -2);
  return `${head},\n  "items": [\n${items.map((i) => "    " + JSON.stringify(i)).join(",\n")}\n  ]\n}\n`;
}
