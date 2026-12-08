// Adapter for doozan/spanish_data: frequency.csv (lemmatized OpenSubtitles counts)
// and es-en.data (parsed English Wiktionary). Spanish only, but already lemmatized,
// which beats folding raw word forms ourselves.
import type { DictEntry, LemmaRow, PartOfSpeech, Sense } from "../types.js";

/** doozan's POS tags to ours. Tags not listed (prop, none, contraction, ...) are dropped. */
export const DOOZAN_POS: Record<string, PartOfSpeech> = {
  n: "noun",
  v: "verb",
  adj: "adjective",
  adv: "adverb",
  pron: "pronoun",
  determiner: "determiner",
  art: "article",
  num: "numeral",
  prep: "preposition",
  conj: "conjunction",
  interj: "interjection",
};

/**
 * Parse frequency.csv. Columns: count,spanish,pos,flags,usage.
 * usage looks like "8013166:es|1052612:ser|...". No field contains a comma.
 */
export function parseFrequencyCsv(text: string): LemmaRow[] {
  const lines = text.split(/\r?\n/).filter((l) => l.trim() !== "");
  const header = lines.shift();
  if (header !== "count,spanish,pos,flags,usage") {
    throw new Error(`Unexpected frequency.csv header: ${header}`);
  }
  const rows: LemmaRow[] = [];
  lines.forEach((line, i) => {
    const cols = line.split(",");
    if (cols.length !== 5) throw new Error(`frequency.csv line ${i + 2}: expected 5 columns`);
    const [count, lemma, tag, flags, usage] = cols;
    const pos = DOOZAN_POS[tag];
    if (!pos) return;
    rows.push({
      count: Number(count),
      lemma,
      pos,
      // NOUSAGE: no word forms counted. DUPLICATE marks a lemma whose forms are also counted
      // under another lemma (bueno/buena); those are real words, so the manifest doesn't skip them.
      flags: flags ? flags.split("|") : [],
      forms: usage
        .split("|")
        .filter(Boolean)
        .map((pair) => {
          const at = pair.indexOf(":");
          return { count: Number(pair.slice(0, at)), form: pair.slice(at + 1) };
        }),
    });
  });
  return rows;
}

/**
 * Parse es-en.data, keeping only the lemmas in `wanted` (the file is 18 MB).
 * Format: entries separated by "_____", lemma on the next line, then one or more
 * "pos:" sections with indented "g:", "gloss:"/"_gloss:" and nested "q:" qualifier lines.
 * Returns a map keyed "lemma/pos" with our POS names.
 */
export function parseWiktionaryData(text: string, wanted?: Set<string>): Map<string, DictEntry> {
  const out = new Map<string, DictEntry>();
  for (const block of text.split(/^_____\r?$/m)) {
    const lines = block.split(/\r?\n/).filter((l) => l !== "");
    const lemma = lines.shift();
    if (!lemma || (wanted && !wanted.has(lemma))) continue;

    let entry: DictEntry | undefined;
    let sense: Sense | undefined;
    let senseIndent = 2;
    for (const line of lines) {
      const top = /^pos: (\S+)/.exec(line);
      if (top) {
        const pos = DOOZAN_POS[top[1]];
        if (!pos) {
          entry = undefined;
          continue;
        }
        const key = `${lemma}/${pos}`;
        // A lemma can have several etymologies with the same POS; merge them.
        entry = out.get(key) ?? { lemma, pos, senses: [] };
        out.set(key, entry);
        sense = undefined;
        continue;
      }
      if (!entry) continue;
      const field = /^( +)(\w+): (.*)$/.exec(line);
      if (!field) continue;
      const [, spaces, name, value] = field;
      const indent = spaces.length;
      if (indent === 2 && name === "g" && !entry.gender) entry.gender = value;
      else if (name === "gloss" || name === "_gloss") {
        // "_gloss" lines are sub-senses nested under a heading gloss; keep them in order.
        sense = { gloss: value, qualifiers: [] };
        senseIndent = indent;
        entry.senses.push(sense);
      } else if (name === "q" && sense && indent === senseIndent + 2) sense.qualifiers.push(value);
      else if (indent <= senseIndent) sense = undefined;
    }
  }
  return out;
}
