// Task bodies as plain functions: no SDK, no Render. tasks.ts registers them,
// and tests call them directly with a pool pointed at a throwaway database.
import type pg from "pg";
import {
  appendFacts, getAttempt, getAttemptAudio, listFacts, markFailed, markGraded, setTranscript, type AttemptCard, type FactInput,
} from "@dimelo/db";
import { cardPrompt, corpora, corpusOf, DEFAULT_CORPUS, validateFact } from "@dimelo/corpus";
import type { Grade, Providers } from "./providers/index.js";
import { schedule } from "@dimelo/fold";

export async function dbPing(db: pg.Pool) {
  const host = new URL(process.env.DATABASE_URL ?? "postgres://unset").hostname;
  const { rows } = await db.query("SELECT now() AS now, count(*)::int AS facts FROM facts");
  return {
    dbHost: host,
    now: rows[0].now as Date,
    facts: rows[0].facts as number,
    corpora: Object.fromEntries(
      Object.values(corpora).map((c) => [c.manifest.id, { version: c.manifest.version, vocabItems: c.vocab.length }]),
    ),
  };
}

export type RecordResult =
  | { recorded: true; factIds: string[] }
  | { recorded: false; reason: string };

/**
 * Validate every fact against its corpus manifest, then append them all in one
 * statement. Facts usually come from one attempt: a single answer can show several
 * items and skills (and if the user said a different word entirely, the grader
 * writes recall ✗ for the expected item, tagged <corpus>:lexical:...).
 *
 * Invalid input is returned as a rejection, not thrown: a throw would be retried,
 * and retrying can't fix a bad id.
 */
export async function recordFacts(db: pg.Pool, facts: FactInput[]): Promise<RecordResult> {
  if (!Array.isArray(facts) || facts.length === 0) return { recorded: false, reason: "No facts to record." };
  for (const [i, f] of facts.entries()) {
    const problem = validateFact(f);
    if (problem) return { recorded: false, reason: facts.length > 1 ? `Fact ${i}: ${problem}` : problem };
  }
  const saved = await appendFacts(db, facts);
  return { recorded: true, factIds: saved.map((f) => f.id) };
}

export interface GenerateCardsArgs {
  userId: string;
  /** ISO time to plan for. Default: now. Passing it makes a run replayable. */
  at?: string;
  size?: number;
}

/**
 * Build a deck from the user's facts: a pure schedule over the fold, plus each
 * card's prompt. Nothing is stored: the same facts and time give the same deck, so
 * the web service can compute it too, and any deck can be replayed later.
 */
export async function generateCards(db: pg.Pool, { userId, at, size }: GenerateCardsArgs) {
  const now = at ? new Date(at) : new Date();
  const facts = await listFacts(db, userId);
  const plan = schedule(corpora[DEFAULT_CORPUS], facts, now, { size });
  return {
    at: now.toISOString(),
    facts: facts.length,
    cards: plan.cards.map((c) => ({ ...c, ...cardPrompt(c.itemId)! })),
    mix: plan.mix,
    recurringTags: plan.recurringTags,
    bands: plan.bands,
  };
}

// ---- gradeAnswer: one answer -> transcript -> grade -> facts -------------------
// Each function is one step of the gradeAnswer flow. Steps' results are recorded by
// Render, so a replay after a crash doesn't transcribe or grade (pay) again.

/** Thrown for an answer that can never be graded, so retrying is pointless. */
export class UngradableError extends Error {}

/** A grade plus who made it (recorded on every fact). */
export type NamedGrade = Grade & { grader: string };

/**
 * Step 1. Typed answers pass straight through; audio goes to the transcriber. With
 * a one-call audio grader (AI_PROVIDER=gemini-audio) the grade comes back here too,
 * and step 2 reuses it instead of paying for a second call.
 */
export async function transcribeAttempt(db: pg.Pool, ai: Providers, attemptId: string): Promise<{ transcript: string; grade?: NamedGrade }> {
  const attempt = await getAttempt(db, attemptId);
  if (!attempt) throw new UngradableError(`No attempt ${attemptId}`);
  if (attempt.transcript !== null) return { transcript: attempt.transcript };
  // "I don't know" (or a skip) has nothing to hear: no transcriber call, no cost.
  if (attempt.outcome !== "answered") return { transcript: "" };
  let transcript: string;
  if (attempt.source === "typed") {
    transcript = attempt.typedAnswer ?? "";
  } else {
    const clip = await getAttemptAudio(db, attemptId);
    if (!clip) throw new UngradableError(`Attempt ${attemptId} has no audio`);
    if (ai.audioGrader) {
      const heard = await ai.audioGrader.listen({ attemptId, audio: clip.audio, audioType: clip.audioType, card: attempt.card });
      await setTranscript(db, attemptId, heard.transcript);
      return { transcript: heard.transcript, grade: { ...heard.grade, grader: ai.audioGrader.name } };
    }
    transcript = await ai.transcriber.transcribe({ attemptId, audio: clip.audio, audioType: clip.audioType, card: attempt.card });
  }
  await setTranscript(db, attemptId, transcript);
  return { transcript };
}

/** Step 2. Decide which of the card's items the answer got right. */
export async function gradeAttempt(db: pg.Pool, ai: Providers, attemptId: string, transcript: string, heard?: NamedGrade | null): Promise<NamedGrade> {
  if (heard) return heard;
  const attempt = await getAttempt(db, attemptId);
  if (!attempt) throw new UngradableError(`No attempt ${attemptId}`);
  if (attempt.outcome !== "answered") return notAnswered(attempt.card, attempt.outcome);
  const grade = await ai.grader.grade({ transcript, card: attempt.card });
  const grader = attempt.source === "spoken" && ai.transcriber.name !== ai.grader.name
    ? `${ai.transcriber.name}+${ai.grader.name}`
    : ai.grader.name;
  return { ...grade, grader };
}

/**
 * The grade for an answer that wasn't given ("I don't know", a skip, a timeout):
 * every item missed, nothing produced. Decided by rule, so no model is asked. These
 * are real misses for the scheduler: admitting you don't know a word is a fact.
 */
export function notAnswered(card: AttemptCard, outcome: string): NamedGrade {
  const answer = card.reference ? ` It's "${card.reference}".` : "";
  return {
    correct: false,
    feedback: outcome === "dont_know" ? `You said you didn't know.${answer}` : `No answer given.${answer}`,
    grader: "rule@1",
    checks: card.items.map((i) => ({ itemId: i.itemId, skill: i.skill, correct: false, errorTags: [], expected: card.items.length === 1 && card.reference ? card.reference : i.expect, produced: null })),
  };
}

/**
 * Step 3. Append one fact per checked item and a 'graded' attempt event, in one
 * transaction. If the attempt was already graded or failed (a replay), nothing is
 * written: attempt_events allows one terminal event per attempt.
 */
export async function recordGrade(db: pg.Pool, attemptId: string, grade: Grade & { grader: string }): Promise<RecordResult> {
  const attempt = await getAttempt(db, attemptId);
  if (!attempt) return { recorded: false, reason: `No attempt ${attemptId}` };
  const facts: FactInput[] = grade.checks.map((c) => ({
    userId: attempt.userId, attemptId, itemId: c.itemId, skill: c.skill, correct: c.correct, errorTags: c.errorTags,
    corpusVersion: corpora[corpusOf(c.itemId)].manifest.version, source: attempt.source, grader: grade.grader,
    prompt: attempt.card.prompt, answer: attempt.transcript,
    slot: c.slot, expected: c.expected, produced: c.produced, features: c.features,
    confusedWith: c.confusedWith, confidence: c.confidence,
  }));
  for (const f of facts) {
    const problem = validateFact(f);
    if (problem) return { recorded: false, reason: problem };
  }
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    if (!(await markGraded(client, attemptId, { correct: grade.correct, feedback: grade.feedback, grader: grade.grader }))) {
      await client.query("ROLLBACK");
      return { recorded: false, reason: "Already graded." };
    }
    const saved = await appendFacts(client, facts);
    await client.query("COMMIT");
    return { recorded: true, factIds: saved.map((f) => f.id) };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

/** When a step fails for good: the UI stops waiting and says so. */
export async function failAttempt(db: pg.Pool, attemptId: string, error: string): Promise<void> {
  await markFailed(db, attemptId, error);
}
