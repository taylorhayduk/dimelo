// The fake card writer: phrases and sentences from fixed templates and a small
// regular-verb conjugator, so a fresh fork with no API key still gets phrase,
// sentence and verb-drill cards. A model writes far better ones (AI_PROVIDER);
// these only have to be right, which validateCard checks like any other card.
import { getItem, normalizeAnswer } from "./index.js";
import { glossCore, skillFor, withArticle, wordCard, type CardItem, type SpecLike, type WrittenCard } from "./cards.js";
import type { GrammarItem, VocabItem } from "./types.js";

// ---- a tiny conjugator: regular verbs only ------------------------------------

/** Verbs whose forms aren't regular somewhere in these tenses. The fake skips them. */
const IRREGULAR = new Set((
  "ser estar ir tener hacer poder decir querer saber venir poner salir dar ver haber oír traer conocer caer valer " +
  "pedir dormir sentir pensar volver jugar encontrar empezar contar seguir servir morir preferir entender recordar " +
  "mostrar mover perder llover cerrar despertar comenzar costar sentar probar soler conducir producir traducir " +
  "elegir repetir vestir medir reír sonreír construir destruir incluir huir leer creer oler andar caber satisfacer " +
  "mentir divertir convertir sugerir advertir herir colgar volar soñar acordar acostar almorzar devolver mover " +
  "llegar buscar pagar sacar tocar jugar empezar explicar practicar indicar coger escoger proteger dirigir " +
  "seguir conseguir distinguir averiguar"
).split(/\s+/));

export type Tense = "present" | "preterite" | "imperfect" | "future" | "conditional" | "progressive" | "perfect" | "goingTo";

/** Which grammar points the fake can drill, by the tense they're about. */
export const TENSE_OF: Record<string, Tense> = {
  "es:gram:present-regular-ar": "present", "es:gram:present-for-habits": "present",
  "es:gram:preterite-regular": "preterite", "es:gram:imperfect": "imperfect",
  "es:gram:future-simple": "future", "es:gram:conditional-hypothesis": "conditional", "es:gram:conditional-courtesy": "conditional",
  "es:gram:present-progressive": "progressive", "es:gram:present-perfect": "perfect", "es:gram:ir-a-future": "goingTo",
};

const PERSONS = [
  { en: "I", n: 0 }, { en: "you", n: 1 }, { en: "she", n: 2 }, { en: "we", n: 3 }, { en: "they", n: 4 },
] as const;

const ENDINGS: Record<"present" | "preterite" | "imperfect", Record<"ar" | "er" | "ir", string[]>> = {
  present: { ar: ["o", "as", "a", "amos", "an"], er: ["o", "es", "e", "emos", "en"], ir: ["o", "es", "e", "imos", "en"] },
  preterite: { ar: ["é", "aste", "ó", "amos", "aron"], er: ["í", "iste", "ió", "imos", "ieron"], ir: ["í", "iste", "ió", "imos", "ieron"] },
  imperfect: { ar: ["aba", "abas", "aba", "ábamos", "aban"], er: ["ía", "ías", "ía", "íamos", "ían"], ir: ["ía", "ías", "ía", "íamos", "ían"] },
};
const FUTURE = ["é", "ás", "á", "emos", "án"];
const CONDITIONAL = ["ía", "ías", "ía", "íamos", "ían"];
const ESTAR = ["estoy", "estás", "está", "estamos", "están"];
const HABER = ["he", "has", "ha", "hemos", "han"];
const IR = ["voy a", "vas a", "va a", "vamos a", "van a"];

export function isRegular(lemma: string): boolean {
  return /^[a-zñ]+(ar|er|ir)$/.test(lemma) && !IRREGULAR.has(lemma);
}

/** The form of a regular verb, or undefined for one the fake can't conjugate. */
export function conjugate(lemma: string, tense: Tense, person: number): string | undefined {
  if (!isRegular(lemma)) return undefined;
  const cls = lemma.slice(-2) as "ar" | "er" | "ir";
  const stem = lemma.slice(0, -2);
  switch (tense) {
    case "present": case "preterite": case "imperfect": return stem + ENDINGS[tense][cls][person];
    case "future": return lemma + FUTURE[person];
    case "conditional": return lemma + CONDITIONAL[person];
    case "progressive": return `${ESTAR[person]} ${stem}${cls === "ar" ? "ando" : "iendo"}`;
    case "perfect": return `${HABER[person]} ${stem}${cls === "ar" ? "ado" : "ido"}`;
    case "goingTo": return `${IR[person]} ${lemma}`;
  }
}

// ---- templates ---------------------------------------------------------------------

const verbEn = (v: VocabItem) => v.en[0].replace(/\([^)]*\)/g, "").replace(/^\s*to\s+/i, "").trim();

/** A short phrase around one word, both ways round. Undefined when there's no template for it. */
function phrase(v: VocabItem): { en: string; es: string } | undefined {
  const en = v.en[0].replace(/\([^)]*\)/g, "").trim();
  if (v.pos === "noun" && /^[mf]/.test(v.gender ?? "")) return { en: `the ${en.replace(/^(the|a|an)\s+/i, "")}`, es: withArticle(v) };
  if (v.pos === "adjective") return { en: `very ${en}`, es: `muy ${v.lemma}` };
  if (v.pos === "verb") {
    const form = conjugate(v.lemma, "present", 3);
    if (form) return { en: `we ${verbEn(v)}`, es: `nosotros ${form}` };
  }
  return undefined;
}

function item(itemId: string, direction: SpecLike["direction"], expect: string, extra: Partial<CardItem> = {}): CardItem {
  const it = getItem(itemId)!;
  return { itemId, skill: skillFor(it, direction), expect: normalizeAnswer(expect), ...extra };
}

/** A card for a spec from templates, or the word card when no template fits. */
export function templateCard(spec: SpecLike, seed = 0): WrittenCard | undefined {
  const [first, second] = spec.targets.map(getItem);
  if (!first) return undefined;
  const { direction } = spec;
  const flip = (en: string, es: string) => (direction === "en-es" ? { prompt: en, reference: es } : { prompt: es, reference: en });

  // Verb drill: a person cue and the verb; the round says which tense. "she · to speak" -> "habló".
  if (first.type === "vocab" && second?.type === "gram" && spec.length === "phrase") {
    const tense = TENSE_OF[second.id];
    const p = PERSONS[seed % PERSONS.length];
    const form = tense && conjugate(first.lemma, tense, p.n);
    if (form) {
      if (direction === "en-es") {
        return {
          direction, length: "phrase", prompt: `${p.en} · ${first.en[0]}`, reference: form, hint: second.title,
          items: [item(first.id, direction, form.split(" ").at(-1)!), item(second.id, direction, form)],
        };
      }
      // es-en: understanding the form. English tense endings are beyond a template,
      // so the fake checks the meaning and who it is: "habló" -> "she (speak)".
      return {
        direction, length: "phrase", prompt: form, reference: `${p.en} (${verbEn(first)})`, hint: second.title,
        items: [item(first.id, direction, glossCore(first.en[0])), item(second.id, direction, p.en)],
      };
    }
    return combine(spec, first, second);
  }

  if (first.type === "gram") return wordCard(first.id, direction);
  if (spec.length === "word") return wordCard(first.id, direction);
  if (spec.length === "sentence" && second?.type === "gram") return combine(spec, first, second);
  const ph = phrase(first);
  if (!ph) return wordCard(first.id, direction);
  const { prompt, reference } = flip(ph.en, ph.es);
  return {
    direction, length: "phrase", prompt, reference,
    items: [item(first.id, direction, direction === "en-es" ? (ph.es.split(" ").at(-1) ?? first.lemma) : glossCore(first.en[0]))],
  };
}

/** The grammar point's example plus the word's phrase, as one two-part card. */
function combine(spec: SpecLike, word: VocabItem, gram: GrammarItem): WrittenCard | undefined {
  const { direction } = spec;
  const ex = gram.examples[0];
  if (!ex) return wordCard(word.id, direction);
  const ph = phrase(word) ?? { en: word.en[0], es: word.lemma };
  const en = `${ex.en} · ${ph.en}`;
  const es = `${ex.es} · ${ph.es}`;
  const wordExpect = direction === "en-es" ? (ph.es.split(" ").at(-1) ?? word.lemma) : glossCore(word.en[0]);
  return {
    direction, length: "sentence", prompt: direction === "en-es" ? en : es, reference: direction === "en-es" ? es : en,
    items: [item(gram.id, direction, direction === "en-es" ? ex.es : ex.en), item(word.id, direction, wordExpect)],
  };
}
