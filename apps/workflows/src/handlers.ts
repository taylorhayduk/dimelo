// Task bodies as plain functions: no SDK, no Render. tasks.ts registers them,
// and tests call them directly with a pool pointed at a throwaway database.
import type pg from "pg";
import { appendFacts, type FactInput } from "@dimelo/db";
import { corpora, validateFact } from "@dimelo/corpus";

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
