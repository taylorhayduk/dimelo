import type { Sense } from "./types.js";

const UNUSABLE_QUALIFIER = /obsolete|archaic|dated|rare|slang|vulgar|derogatory|offensive|euphemistic|dialectal|historical/i;
const UNUSABLE_GLOSS =
  /^Senses relating|\b(form|plural|feminine|masculine|spelling|misspelling|abbreviation|diminutive|augmentative|superlative) of\b|^Used other than|^\(.*\)$/i;
/** Usage notes that Wiktionary writes inline, e.g. "can sometimes be translated with to come". */
const NOT_A_TERM = /translat|sometimes|\bused\b/i;

/**
 * Turn dictionary senses into short English prompts. Takes the first sense that is
 * current and not a cross-reference, strips explanatory brackets, and splits
 * "well; fine; okay" into ["well", "fine", "okay"]. Returns [] if nothing is usable.
 */
export function pickEnglish(senses: Sense[], max = 3): string[] {
  for (const sense of senses) {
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

/** Drop "(explanations)" and "[+con]" grammar notes, including an unbalanced trailing "[...". */
export function stripBrackets(s: string): string {
  let prev: string;
  do {
    prev = s;
    s = s.replace(/\([^()]*\)/g, "").replace(/\[[^[\]]*\]/g, "");
  } while (s !== prev);
  return s.replace(/\[.*$/, "").replace(/^[^[]*\]/, "");
}
