// What every model provider is asked, and how its answer is checked. Providers
// differ only in how they send these and read the reply; the words and the
// schema are shared so a grade means the same thing whoever made it.
import { corpora, corpusOf, getItem, isItemId } from "@dimelo/corpus";
import type { AttemptCard } from "@dimelo/db";
import type { Check, Grade } from "./types.js";

// ---- Transcription: blind and verbatim -----------------------------------------

/**
 * For LLM listeners (Gemini). Never includes the card: a listener that knows the
 * expected answer tends to hear it.
 */
export const TRANSCRIBE_INSTRUCTIONS = `You transcribe short recordings for a Spanish-learning app.
The speaker is an English speaker learning Spanish, so they make mistakes. Your transcript is the evidence used to grade them, so it must be exactly what they said.

Rules:
- Write every word you hear, in the order you hear it, in the language it was spoken.
- Never correct anything: keep wrong genders, wrong verb forms, wrong words, missing words, English words, and broken word order exactly as spoken.
- Keep hesitations and fillers (eh, em, um, mm), repeated words and false starts. Write a cut-off word with a hyphen, like "com-".
- Do not finish unfinished words or sentences. Do not translate.
- If a word is unintelligible, write [?] for it. If there is no speech, return an empty string.
- Plain punctuation only. No notes or explanations.`;

/**
 * For Whisper-style recognizers (OpenAI, Groq). Their prompt is treated as
 * preceding context, so it shows the style we want: a hesitant learner whose
 * mistakes are left in.
 */
export const TRANSCRIBE_STYLE_PROMPT =
  "Estudiante de español, transcripción literal sin corregir. Eh... yo, yo tengo una problema con... con el tarea. Ayer yo comía en, em, en casa de mi amigo.";

// ---- Grading: text in, facts JSON out --------------------------------------------

export const GRADE_INSTRUCTIONS = `You grade one spoken answer in a Spanish-learning app. The learner is an English speaker. They saw an English sentence and said it in Spanish. You get the card (the English prompt, one correct Spanish answer, and the items being checked) and a verbatim transcript of what they said.

Rules:
- Judge only the transcript. Never assume they said something that isn't in it. The transcript has no reliable accents or punctuation: ignore spelling and accent marks.
- Return exactly one check for every item listed, with its itemId and skill unchanged.
- correct is true only if the learner produced that item correctly and it fits the sentence. Another valid way to say the whole sentence is fine, but for a vocab item, a different word is not that item: mark it false, tag it lexical, and put the item they used in confusedWith if you can name it as "<corpus>:vocab:<lemma>:<pos>" (otherwise null).
- A grammar item is judged on the form, even if the vocabulary around it is wrong.
- slot: number the words or phrases of the correct answer that the items are about, 0, 1, 2... in sentence order. Checks about the same word share a slot (a verb's vocab item and its tense item, for example).
- expected: the form that was right in this sentence. produced: what the learner said in that place, or null if they left it out.
- features: the Universal Dependencies features of the expected form, written "Key=Value|Key=Value" (e.g. "Mood=Ind|Number=Sing|Person=1|Tense=Imp"), or "" when they don't apply.
- errorTags: only when correct is false, and only from the allowed list given for that item, written exactly as listed or as "<corpus>:<category>:<detail>" with an allowed category. Empty when correct is true.
- confidence: 0 to 1, how sure you are of this check. Lower it when the transcript is garbled or ambiguous.
- feedback: one short, kind sentence in plain English for the learner. No grammar terms. You may quote the correct Spanish.
- If the card's direction is "es-en", it's the other way round: they saw the Spanish (card.prompt) and answered in English. Judge only whether they understood each item: any natural English that carries its meaning is right, and the English itself isn't graded. Skill is "recognize"; expected and produced are English words; errorTags only for a meaning they got wrong (lexical) or a form they misread (tense, person, number...).`;

/** The card as the grader sees it: everything needed to judge, nothing about the learner. */
export function gradeRequest(card: AttemptCard, transcript: string): string {
  const items = card.items.map((c) => {
    const item = getItem(c.itemId);
    const manifest = corpora[corpusOf(c.itemId)]?.manifest;
    const base = { itemId: c.itemId, skill: c.skill, lookFor: c.expect };
    const allowedErrorCategories = manifest?.errorCategories ?? [];
    if (item?.type === "gram") return { ...base, grammar: item.title, rule: item.rule, allowedErrorTags: item.errorTags, allowedErrorCategories };
    if (item?.type === "vocab") return { ...base, word: item.lemma, partOfSpeech: item.pos, meaning: item.en.slice(0, 3), allowedErrorCategories };
    return { ...base, allowedErrorCategories };
  });
  if (card.direction === "es-en") {
    return JSON.stringify({ card: { direction: "es-en", spanish: card.prompt, oneCorrectAnswer: card.reference ?? null, items }, transcript }, null, 2);
  }
  return JSON.stringify({ card: { direction: "en-es", english: card.prompt, oneCorrectAnswer: card.reference ?? null, items }, transcript }, null, 2);
}

/** Model-facing schema for one check. Every field required: strict modes (OpenAI, Groq) need that. */
function checkSchema(card: AttemptCard) {
  return {
    type: "object",
    additionalProperties: false,
    properties: {
      itemId: { type: "string", enum: [...new Set(card.items.map((c) => c.itemId))] },
      skill: { type: "string", enum: [...new Set(card.items.map((c) => c.skill))] },
      slot: { type: "integer" },
      expected: { type: "string" },
      produced: { type: ["string", "null"] },
      correct: { type: "boolean" },
      errorTags: { type: "array", items: { type: "string" } },
      confusedWith: { type: ["string", "null"] },
      features: { type: "string" },
      confidence: { type: "number" },
    },
    required: ["itemId", "skill", "slot", "expected", "produced", "correct", "errorTags", "confusedWith", "features", "confidence"],
  };
}

/** JSON Schema for a grade. With `withTranscript`, the reply starts with the transcript (the one-call audio path). */
export function gradeSchema(card: AttemptCard, withTranscript = false) {
  const properties: Record<string, unknown> = {};
  if (withTranscript) properties.transcript = { type: "string" };
  properties.checks = { type: "array", items: checkSchema(card) };
  properties.feedback = { type: "string" };
  return { type: "object", additionalProperties: false, properties, required: Object.keys(properties) };
}

/** For the one-call audio path: transcribe first (verbatim rules), then grade. */
export const LISTEN_AND_GRADE_INSTRUCTIONS = `${TRANSCRIBE_INSTRUCTIONS}

Then grade the answer. First write the transcript field from the audio alone, as if you had not seen the card: the card says what was hoped for, not what was said.

${GRADE_INSTRUCTIONS}`;

// ---- Checking the reply ------------------------------------------------------------

/** The model's reply can't be turned into facts. Retrying may help (models vary). */
export class GraderOutputError extends Error {}

type RawCheck = {
  itemId?: unknown; skill?: unknown; slot?: unknown; expected?: unknown; produced?: unknown; correct?: unknown;
  errorTags?: unknown; confusedWith?: unknown; features?: unknown; confidence?: unknown;
};

/** "Tense=Imp|Person=1" -> { Tense: "Imp", Person: "1" }. Malformed pairs are dropped. */
export function parseFeatures(s: unknown): Record<string, string> | undefined {
  if (typeof s !== "string" || !s.trim()) return undefined;
  const out: Record<string, string> = {};
  for (const pair of s.split("|")) {
    const m = /^\s*([A-Za-z][A-Za-z0-9[\]]*)\s*=\s*([A-Za-z0-9,]+)\s*$/.exec(pair);
    if (m) out[m[1]] = m[2];
  }
  return Object.keys(out).length ? out : undefined;
}

function cleanTags(itemId: string, tags: unknown): string[] {
  const manifest = corpora[corpusOf(itemId)]?.manifest;
  if (!manifest || !Array.isArray(tags)) return [];
  return [...new Set(tags.filter((t): t is string => {
    if (typeof t !== "string") return false;
    const [corpus, category, detail] = t.split(":");
    return corpus === manifest.id && manifest.errorCategories.includes(category) && !!detail;
  }))];
}

/**
 * Turn a model's JSON reply into a Grade the ledger accepts. Strict where a wrong
 * answer would corrupt the ledger (every card item exactly once, real ids and
 * skills); forgiving about detail (bad tags, features or confusedWith are dropped).
 */
export function parseGrade(raw: unknown, card: AttemptCard): Grade & { transcript?: string } {
  let data: unknown = raw;
  if (typeof raw === "string") {
    try {
      data = JSON.parse(raw.trim().replace(/^```(?:json)?\s*|\s*```$/g, ""));
    } catch {
      throw new GraderOutputError(`Grader reply isn't JSON: ${raw.slice(0, 200)}`);
    }
  }
  const obj = data as { checks?: unknown; feedback?: unknown; transcript?: unknown };
  if (!obj || !Array.isArray(obj.checks)) throw new GraderOutputError("Grader reply has no checks array.");

  const byKey = new Map<string, RawCheck>();
  for (const c of obj.checks as RawCheck[]) {
    if (c && typeof c.itemId === "string" && typeof c.skill === "string") {
      const key = `${c.itemId}|${c.skill}`;
      if (!byKey.has(key)) byKey.set(key, c);
    }
  }

  const checks: Check[] = card.items.map((item, i) => {
    const c = byKey.get(`${item.itemId}|${item.skill}`);
    if (!c) throw new GraderOutputError(`Grader skipped ${item.itemId} (${item.skill}).`);
    if (typeof c.correct !== "boolean") throw new GraderOutputError(`Grader gave no verdict for ${item.itemId}.`);
    const check: Check = {
      itemId: item.itemId,
      skill: item.skill,
      correct: c.correct,
      errorTags: c.correct ? [] : cleanTags(item.itemId, c.errorTags),
      slot: Number.isInteger(c.slot) && (c.slot as number) >= 0 ? (c.slot as number) : i,
    };
    if (typeof c.expected === "string" && c.expected.trim()) check.expected = c.expected.trim();
    if (c.produced === null) check.produced = null;
    else if (typeof c.produced === "string") check.produced = c.produced.trim() || null;
    if (!c.correct && isItemId(c.confusedWith) && c.confusedWith !== item.itemId) check.confusedWith = c.confusedWith;
    const features = parseFeatures(c.features);
    if (features) check.features = features;
    if (typeof c.confidence === "number" && Number.isFinite(c.confidence)) check.confidence = Math.min(1, Math.max(0, c.confidence));
    return check;
  });

  const feedback = typeof obj.feedback === "string" && obj.feedback.trim() ? obj.feedback.trim().slice(0, 300) : checks.every((c) => c.correct) ? "Spot on." : "Not quite.";
  const grade: Grade & { transcript?: string } = { correct: checks.every((c) => c.correct), feedback, checks };
  if (typeof obj.transcript === "string") grade.transcript = obj.transcript.trim();
  return grade;
}
