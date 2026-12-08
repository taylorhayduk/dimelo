import pg from "pg";

/** Shared Postgres pool. Every app connects through DATABASE_URL. */
export function createPool(connectionString = process.env.DATABASE_URL): pg.Pool {
  if (!connectionString) {
    throw new Error("DATABASE_URL is not set. Copy .env.example to .env, or set it in the Render dashboard.");
  }
  return new pg.Pool({ connectionString, max: 5 });
}

export type VocabFactInput = {
  userId: string;
  vocabItemId: string;
  correct: boolean;
  source: "typed" | "spoken";
  attemptId?: string | null;
  prompt?: string | null;
  answer?: string | null;
};

export type VocabFact = VocabFactInput & { id: string; createdAt: Date };

/**
 * Append one fact to the ledger. The table refuses UPDATE, so this is the only write path.
 * vocabItemId is a corpus id (e.g. 'vocab:casa:noun'). The corpus isn't in Postgres, so
 * callers validate it against @dimelo/corpus before calling this.
 */
export async function appendVocabFact(db: pg.Pool | pg.PoolClient, f: VocabFactInput): Promise<VocabFact> {
  const { rows } = await db.query(
    `INSERT INTO vocab_facts (user_id, vocab_item_id, correct, source, attempt_id, prompt, answer)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING id::text, created_at`,
    [f.userId, f.vocabItemId, f.correct, f.source, f.attemptId ?? null, f.prompt ?? null, f.answer ?? null],
  );
  return { ...f, id: rows[0].id, createdAt: rows[0].created_at };
}

/** Facts for one user in ledger order: the input to the fold. */
export async function listVocabFacts(db: pg.Pool, userId: string): Promise<VocabFact[]> {
  const { rows } = await db.query(
    `SELECT id::text, user_id, vocab_item_id, correct, source, attempt_id, prompt, answer, created_at
       FROM vocab_facts WHERE user_id = $1 ORDER BY created_at, id`,
    [userId],
  );
  return rows.map((r) => ({
    id: r.id, userId: r.user_id, vocabItemId: r.vocab_item_id, correct: r.correct, source: r.source,
    attemptId: r.attempt_id, prompt: r.prompt, answer: r.answer, createdAt: r.created_at,
  }));
}

/** "Reset my ledger": the one sanctioned delete, opted into per transaction. */
export async function resetVocabFacts(db: pg.Pool, userId: string): Promise<number> {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL dimelo.allow_ledger_delete = 'on'");
    const res = await client.query("DELETE FROM vocab_facts WHERE user_id = $1", [userId]);
    await client.query("COMMIT");
    return res.rowCount ?? 0;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

export { migrate } from "./migrate.js";
export { explainConnectionError } from "./diagnose.js";
