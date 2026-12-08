/** Small row builders for tests. Each test file has its own database, so ids only need to be unique per file. */
import type pg from "pg";
import { randomUUID } from "node:crypto";
import { corpusVersion, vocab } from "@dimelo/corpus";
import type { FactInput } from "@dimelo/db";

let n = 0;

/** Insert a Better Auth user row directly, skipping sign-up. Returns its id. */
export async function insertUser(db: pg.Pool | pg.Client, id = `user_${++n}`): Promise<string> {
  await db.query(
    `INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
     VALUES ($1, $1, $1 || '@example.test', false, now(), now())`,
    [id],
  );
  return id;
}

/**
 * Any real vocab item id from the corpus (JSON in @dimelo/corpus, not a table).
 * The db argument is unused and kept so existing call sites don't change.
 */
export async function anyVocabItemId(_db?: unknown, offset = 0): Promise<string> {
  const item = vocab[offset];
  if (!item) throw new Error(`The corpus has no item at offset ${offset}.`);
  return item.id;
}

/**
 * A valid fact for the facts table: a manual, typed recall of the first corpus item,
 * in a fresh attempt. Override any field.
 */
export function factInput(overrides: Partial<FactInput> & { userId: string }): FactInput {
  return {
    attemptId: randomUUID(),
    itemId: vocab[0].id,
    skill: "recall",
    correct: true,
    errorTags: [],
    corpusVersion: corpusVersion,
    source: "typed",
    grader: "manual",
    ...overrides,
  };
}
