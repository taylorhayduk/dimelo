// Task bodies as plain functions: no SDK, no Render. tasks.ts registers them,
// and tests call them directly with a pool pointed at a throwaway database.
import type pg from "pg";
import {
  appendFacts, getAttempt, getAttemptAudio, getLesson, getRound, insertCards, listCards, listFacts, markFailed, markGraded, saveLessonResult, setTranscript,
  type AttemptCard, type FactInput,
} from "@dimelo/db";
import { cardRecord, corpora, corpusOf, validateFact, wordCard } from "@dimelo/corpus";
import type { Grade, Providers } from "./providers/index.js";
import { weakSpots, type CardSpec } from "@dimelo/fold";
import { runLessonAgent, type LessonModel, type Step, type ToolDeps, type WebSearch } from "./agent.js";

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
  roundId: string;
}

/**
 * Write the round's phrase and sentence cards. The web service plans the round
 * (card specs) and writes its single-word cards itself; this writes the rest in
 * one batch with the configured writer (fake templates, or a model a few specs
 * per call). A spec the writer can't do, or whose card fails validation, gets a
 * plain word card instead, so the round is always complete. Positions that
 * already have a card are skipped: a replayed run writes nothing new.
 */
export async function generateCards(db: pg.Pool, ai: Providers, { roundId }: GenerateCardsArgs) {
  const round = await getRound(db, roundId);
  if (!round) throw new UngradableError(`No round ${roundId}`);
  const have = new Set((await listCards(db, roundId)).map((c) => c.position));
  const todo = (round.specs as unknown as CardSpec[]).filter((s) => !have.has(s.position));
  if (!todo.length) return { roundId, written: 0, fallback: 0, writer: ai.writer.name };
  const level = typeof round.settings.learnerLevel === "string" ? round.settings.learnerLevel : undefined;
  const written = await ai.writer.write(todo, { learnerLevel: level });
  let fallback = 0;
  const cards = todo.flatMap((spec, i) => {
    const w = written[i];
    if (w) return [{ position: spec.position, card: cardRecord(w, spec, ai.writer.name) }];
    const plain = wordCard(spec.targets[0], spec.direction);
    if (!plain) return [];
    fallback++;
    return [{ position: spec.position, card: cardRecord(plain, spec, "fallback@1") }];
  });
  const saved = await insertCards(db, round, cards);
  return { roundId, written: saved.length - fallback, fallback, writer: ai.writer.name };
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

/**
 * Build one lesson with the agent, as flow code: every await goes through `step`.
 * A Render flow may only await ctx calls (anything else, a database query
 * included, fails the run with FlowFailedError), so loading the lesson, each
 * model turn, each tool call and saving the result are all steps. A lesson that
 * already has a result is left alone, so a replayed run writes nothing.
 */
export async function buildLesson(
  db: pg.Pool,
  agent: { model: LessonModel; search: WebSearch },
  lessonId: string,
  step: Step = (_name, fn, args) => fn(...args),
): Promise<{ lessonId: string; done: boolean; model: string; steps: number; error?: string }> {
  const lesson = await step("load", async (id: string) => {
    const l = await getLesson(db, id);
    if (!l) throw new Error(`Lesson ${id} not found.`);
    return { userId: l.userId, status: l.status, model: l.model, steps: l.trace.length };
  }, [lessonId]);
  if (lesson.status !== "writing") return { lessonId, done: lesson.status === "done", model: lesson.model ?? agent.model.name, steps: lesson.steps };
  const deps: ToolDeps = {
    // Runs inside a tool step (see runLessonAgent), so its query is allowed.
    weakSpots: async (limit) => weakSpots(await listFacts(db, lesson.userId), limit),
    search: agent.search,
  };
  const out = await runLessonAgent(agent.model, deps, { step });
  await step("save", (id: string, o: typeof out) => saveLessonResult(db, { lessonId: id, markdown: o.markdown, trace: o.trace, model: o.model }), [lessonId, out]);
  return { lessonId, done: true, model: out.model, steps: out.trace.length };
}

/** Record why a lesson couldn't be written, so the page stops waiting. */
export async function failLesson(db: pg.Pool, lessonId: string, model: string, error: string): Promise<void> {
  await saveLessonResult(db, { lessonId, error: error.slice(0, 500), trace: [], model });
}
