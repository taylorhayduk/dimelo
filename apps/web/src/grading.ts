// Starting gradeAnswer for a saved answer, shared by the API and the regrade script.
import type pg from "pg";
import { markFailed, setAttemptRun, type Attempt } from "@dimelo/db";
import type { startFlow as StartFlow } from "./workflows.js";

/**
 * Start (or restart) grading for one saved answer. The idempotency key is the
 * attempt id plus how many runs have failed, so a retried start returns the same
 * run, while grading a failed answer again gets a new one.
 */
export async function startGrading(pool: pg.Pool, startFlow: typeof StartFlow, attempt: Attempt): Promise<string> {
  const idempotencyKey = attempt.failures ? `${attempt.id}:again${attempt.failures}` : attempt.id;
  try {
    const { flowRunId } = await startFlow("gradeAnswer", [attempt.id], { idempotencyKey });
    await setAttemptRun(pool, attempt.id, flowRunId);
    return flowRunId;
  } catch (err) {
    // Nothing will grade it: say so now rather than leave it pending forever.
    await markFailed(pool, attempt.id, (err as Error).message);
    throw err;
  }
}
