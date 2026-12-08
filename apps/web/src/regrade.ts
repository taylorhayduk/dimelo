// Grade every failed answer again, for all users: `npm run regrade`.
// Use it after fixing a provider setting (a key, a model, the budget). Answers are
// graded from what was saved; each gets a new run and new events, nothing is changed.
import { createPool, listRegradable } from "@dimelo/db";
import { startGrading } from "./grading.js";
import { startFlow } from "./workflows.js";

const pool = createPool();
const failed = await listRegradable(pool);
let started = 0;
for (const a of failed) {
  try {
    await startGrading(pool, startFlow, a);
    started++;
  } catch (err) {
    console.error(`${a.id}: ${(err as Error).message}`);
  }
}
console.log(failed.length ? `Started grading again for ${started} of ${failed.length} failed answers.` : "No failed answers to grade.");
await pool.end();
