// Task bodies as plain functions: no SDK, no Render. tasks.ts registers them,
// and tests call them directly with a pool pointed at a throwaway database.
import type pg from "pg";
import { appendVocabFact, type VocabFactInput } from "@dimelo/db";

export async function dbPing(db: pg.Pool) {
  const host = new URL(process.env.DATABASE_URL ?? "postgres://unset").hostname;
  const { rows } = await db.query("SELECT now() AS now, count(*)::int AS vocab_items FROM vocab_items");
  return { dbHost: host, now: rows[0].now as Date, vocabItems: rows[0].vocab_items as number };
}

export async function recordVocabFact(db: pg.Pool, fact: VocabFactInput) {
  const saved = await appendVocabFact(db, fact);
  return { factId: saved.id };
}
