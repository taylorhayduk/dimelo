import { flow, StepError, task, type FlowContext, type Retry, type TaskContext } from "@renderinc/sdk/workflows";
import { createPool, type FactInput } from "@dimelo/db";
import * as handlers from "./handlers.js";
import { budgetFromEnv, lessonAgentFromEnv, pgSpendGuard, providersFromEnv, type Providers } from "./providers/index.js";
import type { Step } from "./agent.js";
import { inlineFlowContext } from "./inline.js";

// One pool per task process, created lazily so importing this file needs no database.
let pool: ReturnType<typeof createPool> | undefined;
const db = () => (pool ??= createPool());
let providers: Providers | undefined;
// Real providers check and record every paid call against AI_DAILY_BUDGET_USD in Postgres.
const ai = () => (providers ??= providersFromEnv(process.env, { guard: pgSpendGuard(db(), budgetFromEnv()) }));
let agent: ReturnType<typeof lessonAgentFromEnv> | undefined;
const lessonAgent = () => (agent ??= lessonAgentFromEnv(process.env, { guard: pgSpendGuard(db(), budgetFromEnv()) }));

/** Close the task process's pool. Tests call it before dropping their database. */
export async function closeDb() {
  await pool?.end();
  pool = undefined;
}

/**
 * Smoke test: proves a workflow run can reach Postgres.
 * On Render this answers whether runs reach the database over the private
 * network (internal URL) or need the external one.
 */
export const dbPing = task(
  { name: "dbPing", timeoutSeconds: 30, retry: { maxRetries: 2, waitDurationMs: 1000, backoffScaling: 2 } },
  async function dbPing(ctx: TaskContext) {
    return { taskRunId: ctx.metadata.taskRunId, ...(await handlers.dbPing(db())) };
  },
);

/**
 * Append an attempt's facts to the ledger, after validating them against the
 * corpus. Takes small JSON args (ids and short strings), never audio: run
 * arguments are capped at 4 MB.
 */
export const recordFacts = task(
  { name: "recordFacts", timeoutSeconds: 30, retry: { maxRetries: 3, waitDurationMs: 500, backoffScaling: 2 } },
  async function recordFacts(ctx: TaskContext, facts: FactInput[]) {
    return { taskRunId: ctx.metadata.taskRunId, ...(await handlers.recordFacts(db(), facts)) };
  },
);

/**
 * Write a practice round's phrase and sentence cards. Started by the web service
 * with the round id only (the specs are in Postgres). A failed model call falls
 * back to word cards inside the run, so retries are for the database.
 */
export const generateCards = task(
  { name: "generateCards", timeoutSeconds: 120, retry: { maxRetries: 2, waitDurationMs: 1000, backoffScaling: 2 } },
  async function generateCards(ctx: TaskContext, args: handlers.GenerateCardsArgs) {
    return { taskRunId: ctx.metadata.taskRunId, ...(await handlers.generateCards(db(), ai(), args)) };
  },
);

// Transcription and grading call outside services (or will): retry them with backoff.
const AI_RETRY: Retry = { maxRetries: 3, waitDurationMs: 1000, backoffScaling: 2 };
const DB_RETRY: Retry = { maxRetries: 3, waitDurationMs: 500, backoffScaling: 2 };

/**
 * Grade one answer: transcribe -> grade -> append facts. Started by the web service
 * with the attempt id only (the audio stays in Postgres; run args are capped at 4 MB).
 * Each step's result is recorded, so a replay doesn't pay twice for a finished step,
 * and recordGrade writes facts at most once per attempt.
 */
export const gradeAnswer = flow({ name: "gradeAnswer", timeoutSeconds: 120 }, gradeAnswerBody);

/**
 * The same three steps as a plain task, for `render workflows dev`, which runs tasks
 * but not flows yet. The web service starts this instead of the flow when
 * RENDER_USE_LOCAL_DEV=true. Steps run inline (same retries), nothing is recorded.
 */
export const gradeAnswerLocal = task(
  { name: "gradeAnswerLocal", timeoutSeconds: 120 },
  async function gradeAnswerLocal(ctx: TaskContext, attemptId: string) {
    return gradeAnswerBody(inlineFlowContext(ctx.metadata.taskRunId ?? "local"), attemptId);
  },
);

async function gradeAnswerBody(ctx: FlowContext, attemptId: string) {
  try {
    const { transcript, grade: heard } = await ctx.step("transcribe", (id: string) => handlers.transcribeAttempt(db(), ai(), id), [attemptId], { retry: AI_RETRY });
    const grade = await ctx.step("grade", (id: string, t: string, h: handlers.NamedGrade | null) => handlers.gradeAttempt(db(), ai(), id, t, h), [attemptId, transcript, heard ?? null], { retry: AI_RETRY });
    const saved = await ctx.step("record", (id: string, g: typeof grade) => handlers.recordGrade(db(), id, g), [attemptId, grade], { retry: DB_RETRY });
    return { flowRunId: ctx.metadata.flowRunId, attemptId, correct: grade.correct, feedback: grade.feedback, ...saved };
  } catch (err) {
    if (!(err instanceof StepError)) throw err;
    await ctx.step("markFailed", (id: string, msg: string) => handlers.failAttempt(db(), id, msg), [attemptId, err.message], { retry: DB_RETRY });
    return { flowRunId: ctx.metadata.flowRunId, attemptId, failed: true as const, error: err.message };
  }
}

/**
 * The lesson agent. Started by the web service with the lesson id only. The model
 * picks its own tools (weak spots from the ledger, corpus lookups, web search) and
 * decides when it's done. Every model turn and tool call is its own recorded step
 * with retries, so a run that fails on turn 4 resumes at turn 4 and doesn't pay
 * again for turns 1 to 3.
 */
export const buildLesson = flow({ name: "buildLesson", timeoutSeconds: 300 }, buildLessonBody);

/** buildLesson as a task, for `render workflows dev` (no flows locally), like gradeAnswerLocal. */
export const buildLessonLocal = task(
  { name: "buildLessonLocal", timeoutSeconds: 300 },
  async function buildLessonLocal(ctx: TaskContext, lessonId: string) {
    return buildLessonBody(inlineFlowContext(ctx.metadata.taskRunId ?? "local"), lessonId);
  },
);

async function buildLessonBody(ctx: FlowContext, lessonId: string) {
  const step: Step = (name, fn, args) => ctx.step(name, fn, args, { retry: AI_RETRY }) as Promise<never>;
  try {
    const out = await handlers.buildLesson(db(), lessonAgent(), lessonId, step);
    return { flowRunId: ctx.metadata.flowRunId, ...out };
  } catch (err) {
    const message = err instanceof StepError ? err.message : (err as Error).message;
    await ctx.step("saveFailure", (id: string, msg: string) => handlers.failLesson(db(), id, agentName(), msg), [lessonId, message], { retry: DB_RETRY });
    return { flowRunId: ctx.metadata.flowRunId, lessonId, done: false, error: message };
  }
}

function agentName() {
  try { return lessonAgent().model.name; } catch { return process.env.AI_PROVIDER?.trim() || "fake"; }
}
