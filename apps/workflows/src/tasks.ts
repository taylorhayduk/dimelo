import { task, type TaskContext } from "@renderinc/sdk/workflows";
import { createPool, type FactInput } from "@dimelo/db";
import * as handlers from "./handlers.js";

// One pool per task process, created lazily so importing this file needs no database.
let pool: ReturnType<typeof createPool> | undefined;
const db = () => (pool ??= createPool());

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
 * Plan a deck from the fold. The nightly cron starts this so tomorrow's first
 * session is ready (and, later, so a model can write richer prompts offline).
 * Takes a user id, never the ledger itself.
 */
export const generateCards = task(
  { name: "generateCards", timeoutSeconds: 60, retry: { maxRetries: 2, waitDurationMs: 1000, backoffScaling: 2 } },
  async function generateCards(ctx: TaskContext, args: handlers.GenerateCardsArgs) {
    return { taskRunId: ctx.metadata.taskRunId, ...(await handlers.generateCards(db(), args)) };
  },
);
