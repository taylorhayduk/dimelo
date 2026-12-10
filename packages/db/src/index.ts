import pg from "pg";

/** Shared Postgres pool. Every app connects through DATABASE_URL. */
export function createPool(connectionString = process.env.DATABASE_URL): pg.Pool {
  if (!connectionString) {
    throw new Error("DATABASE_URL is not set. Copy .env.example to .env, or set it in the Render dashboard.");
  }
  return new pg.Pool({ connectionString, max: 5 });
}

export type FactInput = {
  userId: string;
  /** One answer. Every fact the grader derives from that answer shares it. */
  attemptId: string;
  /** Corpus id, e.g. 'es:vocab:casa:noun'. The corpus (its prefix) is derived from it. */
  itemId: string;
  /** One of the corpus manifest's skills, e.g. 'recall' or 'agreement'. */
  skill: string;
  correct: boolean;
  /** Optional partial credit, 0..1. */
  score?: number | null;
  /** '<corpus>:<category>:<detail>', e.g. 'es:gender:adj-agreement'. */
  errorTags?: string[];
  corpusVersion: number;
  source: "typed" | "spoken";
  /** Who graded it: 'fake@1', 'manual', or a model id. */
  grader: string;
  prompt?: string | null;
  answer?: string | null;
  /** Facts about the same word or span of one answer share a slot (0, 1, 2...). Ties word x grammar. */
  slot?: number | null;
  /** The form that was right here, e.g. 'comía'. */
  expected?: string | null;
  /** The form the learner gave, e.g. 'comí'. null: omitted or didn't know. */
  produced?: string | null;
  /** Universal Dependencies features of the expected form, e.g. { Tense: 'Imp', Person: '1' }. */
  features?: Record<string, string> | null;
  /** The corpus item used instead of the expected one, e.g. 'es:vocab:conocer:verb'. */
  confusedWith?: string | null;
  /** The grader's (or speech-to-text's) confidence in this fact, 0..1. */
  confidence?: number | null;
};

/** The optional, AI-facing detail on a fact (see docs/ledger-ai-ready.md). */
type FactDetail = "slot" | "expected" | "produced" | "features" | "confusedWith" | "confidence";

export type Fact = Required<Omit<FactInput, "score" | "prompt" | "answer" | FactDetail>> & {
  id: string;
  corpus: string;
  score: number | null;
  prompt: string | null;
  answer: string | null;
  createdAt: Date;
} & { [K in FactDetail]: NonNullable<FactInput[K]> | null };

const COLUMNS = [
  "user_id", "attempt_id", "corpus", "item_id", "skill", "correct", "score",
  "error_tags", "corpus_version", "source", "grader", "prompt", "answer",
  "slot", "expected", "produced", "features", "confused_with", "confidence",
] as const;

/**
 * Append the facts from one or more attempts in a single statement, so an attempt
 * is never half-written. The table refuses UPDATE, so this is the only write path.
 * Item ids, skills and error tags are NOT checked here: the corpus isn't in Postgres,
 * so callers validate with validateFact() from @dimelo/corpus first.
 */
export async function appendFacts(db: pg.Pool | pg.PoolClient, facts: FactInput[]): Promise<Fact[]> {
  if (facts.length === 0) return [];
  const params: unknown[] = [];
  const tuples = facts.map((f) => {
    const values = [
      f.userId, f.attemptId, f.itemId.split(":", 1)[0], f.itemId, f.skill, f.correct, f.score ?? null,
      f.errorTags ?? [], f.corpusVersion, f.source, f.grader, f.prompt ?? null, f.answer ?? null,
      f.slot ?? null, f.expected ?? null, f.produced ?? null, f.features ? JSON.stringify(f.features) : null,
      f.confusedWith ?? null, f.confidence ?? null,
    ];
    return `(${values.map((v) => `$${params.push(v)}`).join(", ")})`;
  });
  const { rows } = await db.query(
    `INSERT INTO facts (${COLUMNS.join(", ")}) VALUES ${tuples.join(", ")} RETURNING *, id::text AS id`,
    params,
  );
  return rows.map(toFact);
}

/** Facts for one user in ledger order, (created_at, id): the input to the fold. */
export async function listFacts(db: pg.Pool, userId: string): Promise<Fact[]> {
  const { rows } = await db.query(
    "SELECT *, id::text AS id FROM facts WHERE user_id = $1 ORDER BY facts.created_at, facts.id",
    [userId],
  );
  return rows.map(toFact);
}

function toFact(r: Record<string, any>): Fact {
  return {
    id: r.id, userId: r.user_id, attemptId: r.attempt_id, corpus: r.corpus, itemId: r.item_id,
    skill: r.skill, correct: r.correct, score: r.score, errorTags: r.error_tags,
    corpusVersion: r.corpus_version, source: r.source, grader: r.grader,
    prompt: r.prompt, answer: r.answer, createdAt: r.created_at,
    slot: r.slot, expected: r.expected, produced: r.produced, features: r.features,
    confusedWith: r.confused_with, confidence: r.confidence,
  };
}

/** "Reset my ledger": the one sanctioned delete, opted into per transaction. */
export async function resetFacts(db: pg.Pool, userId: string): Promise<number> {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL dimelo.allow_ledger_delete = 'on'");
    const res = await client.query("DELETE FROM facts WHERE user_id = $1", [userId]);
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
export * from "./attempts.js";
export * from "./rounds.js";
export * from "./lessons.js";
