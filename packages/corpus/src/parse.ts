import type { DictEntry, FrequencyRow, Sense } from "./types.js";

/**
 * Parse frequency.csv. Columns: count,spanish,pos,flags,usage.
 * usage looks like "8013166:es|1052612:ser|...". No field contains a comma.
 */
export function parseFrequencyCsv(text: string): FrequencyRow[] {
  const lines = text.split(/\r?\n/).filter((l) => l.trim() !== "");
  const header = lines.shift();
  if (header !== "count,spanish,pos,flags,usage") {
    throw new Error(`Unexpected frequency.csv header: ${header}`);
  }
  return lines.map((line, i) => {
    const cols = line.split(",");
    if (cols.length !== 5) throw new Error(`frequency.csv line ${i + 2}: expected 5 columns`);
    const [count, lemma, pos, flags, usage] = cols;
    return {
      count: Number(count),
      lemma,
      pos,
      flags: flags ? flags.split("|") : [],
      forms: usage
        .split("|")
        .filter(Boolean)
        .map((pair) => {
          const at = pair.indexOf(":");
          return { count: Number(pair.slice(0, at)), form: pair.slice(at + 1) };
        }),
    };
  });
}

/**
 * Parse es-en.data, keeping only the lemmas in `wanted` (the file is 18 MB).
 * Format: entries separated by "_____", lemma on the next line, then one or more
 * "pos:" sections with indented "g:", "gloss:" and nested "q:" qualifier lines.
 * Returns a map keyed "lemma/pos".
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
        const key = `${lemma}/${top[1]}`;
        // A lemma can have several etymologies with the same POS; merge them.
        entry = out.get(key) ?? { lemma, pos: top[1], senses: [] };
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

const UNUSABLE_QUALIFIER = /obsolete|archaic|dated|rare|slang|vulgar|derogatory|offensive|euphemistic|dialectal|historical/i;
const UNUSABLE_GLOSS = /^Senses relating|\b(form|plural|feminine|masculine|spelling|misspelling|abbreviation|diminutive|augmentative|superlative) of\b|^Used other than|^\(.*\)$/i;

/**
 * Turn a dictionary entry into short English prompts. Takes the first sense that
 * is current and not a cross-reference, strips explanatory parentheses, and splits
 * "well; fine; okay" into ["well", "fine", "okay"]. Returns [] if nothing is usable.
 */
export function pickEnglish(entry: DictEntry, max = 3): string[] {
  for (const sense of entry.senses) {
    if (sense.qualifiers.some((q) => UNUSABLE_QUALIFIER.test(q))) continue;
    // A leading "(of color)" or "(colloquial)" marks a narrower sense; skip it.
    if (/^\(/.test(sense.gloss.trim())) continue;
    if (UNUSABLE_GLOSS.test(sense.gloss)) continue;
    const terms = stripBrackets(sense.gloss)
      .split(/[;,/]/)
      .map((t) => t.replace(/["“”]/g, "").replace(/\s+/g, " ").trim())
      .filter((t) => t.length > 0 && t.length <= 40 && !t.startsWith("-") && !NOT_A_TERM.test(t));
    const unique = [...new Set(terms)];
    if (unique.length > 0) return unique.slice(0, max);
  }
  return [];
}

/** Usage notes that Wiktionary writes inline, e.g. "can sometimes be translated with to come". */
const NOT_A_TERM = /translat|sometimes|\bused\b/i;

/** Drop "(explanations)" and "[+con]" grammar notes, including an unbalanced trailing "[...". */
export function stripBrackets(s: string): string {
  let prev: string;
  do {
    prev = s;
    s = s.replace(/\([^()]*\)/g, "").replace(/\[[^[\]]*\]/g, "");
  } while (s !== prev);
  return s.replace(/\[.*$/, "").replace(/^[^[]*\]/, "");
}
