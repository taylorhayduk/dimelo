/** Small row builders for tests. Each test file has its own database, so ids only need to be unique per file. */
import type pg from "pg";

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

/** Any vocab item id from the seeded corpus. */
export async function anyVocabItemId(db: pg.Pool | pg.Client, offset = 0): Promise<string> {
  const { rows } = await db.query("SELECT id FROM vocab_items ORDER BY id OFFSET $1 LIMIT 1", [offset]);
  if (!rows[0]) throw new Error("No vocab items: is the seed in the test template?");
  return rows[0].id;
}
