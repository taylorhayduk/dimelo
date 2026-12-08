// Task bodies as plain functions: no SDK, no Render. tasks.ts registers them,
// and tests call them directly with a pool pointed at a throwaway database.
import type pg from "pg";
import { appendVocabFact, type VocabFactInput } from "@dimelo/db";
import { corpusVersion, isVocabItemId, vocab } from "@dimelo/corpus";

export async function dbPing(db: pg.Pool) {
  const host = new URL(process.env.DATABASE_URL ?? "postgres://unset").hostname;
  const { rows } = await db.query("SELECT now() AS now, count(*)::int AS facts FROM vocab_facts");
  return {
    dbHost: host,
    now: rows[0].now as Date,
    facts: rows[0].facts as number,
    corpusVersion,
    vocabItems: vocab.length,
  };
}

export type RecordResult = { recorded: true; factId: string } | { recorded: false; reason: string };

/**
 * Validate the corpus id, then append. An unknown id is returned as a rejection
 * instead of thrown: a throw would be retried, and retrying can't fix a bad id.
 */
export async function recordVocabFact(db: pg.Pool, fact: VocabFactInput): Promise<RecordResult> {
  if (!isVocabItemId(fact.vocabItemId)) {
    return { recorded: false, reason: `Unknown vocab item id: ${JSON.stringify(fact.vocabItemId)}` };
  }
  const saved = await appendVocabFact(db, fact);
  return { recorded: true, factId: saved.id };
}
