import { task, type TaskContext } from "@renderinc/sdk/workflows";
import { createPool, type VocabFactInput } from "@dimelo/db";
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
 * Append one vocab fact to the ledger. Takes small JSON args (IDs and short
 * strings), never audio: run arguments are capped at 4 MB.
 */
export const recordVocabFact = task(
  { name: "recordVocabFact", timeoutSeconds: 30, retry: { maxRetries: 3, waitDurationMs: 500, backoffScaling: 2 } },
  async function recordVocabFact(ctx: TaskContext, fact: VocabFactInput) {
    return { taskRunId: ctx.metadata.taskRunId, ...(await handlers.recordVocabFact(db(), fact)) };
  },
);
