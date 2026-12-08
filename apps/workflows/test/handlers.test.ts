// Task bodies as plain functions, against a throwaway database. No SDK involved.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type pg from "pg";
import { createPool, listVocabFacts } from "@dimelo/db";
import { anyVocabItemId, createTestDatabase, insertUser, type TestDatabase } from "@dimelo/testkit";
import { dbPing, recordVocabFact } from "../src/handlers.js";

let tdb: TestDatabase;
let pool: pg.Pool;

beforeAll(async () => {
  tdb = await createTestDatabase();
  pool = createPool(tdb.url);
});
afterAll(async () => {
  await pool.end();
  await tdb.drop();
});

describe("handlers", () => {
  it("dbPing reaches Postgres and reports the in-code corpus", async () => {
    const res = await dbPing(pool);
    expect(res.facts).toBe(0);
    expect(res.vocabItems).toBeGreaterThan(0);
    expect(res.now).toBeInstanceOf(Date);
  });

  it("recordVocabFact appends exactly one fact", async () => {
    const userId = await insertUser(pool);
    const vocabItemId = await anyVocabItemId(pool);
    const res = await recordVocabFact(pool, { userId, vocabItemId, correct: true, source: "spoken" });
    if (!res.recorded) throw new Error(res.reason);
    const facts = await listVocabFacts(pool, userId);
    expect(facts).toHaveLength(1);
    expect(facts[0]).toMatchObject({ id: res.factId, vocabItemId, correct: true, source: "spoken" });
  });

  it("recordVocabFact rejects an id that isn't in the corpus, without writing or throwing", async () => {
    const userId = await insertUser(pool);
    const res = await recordVocabFact(pool, { userId, vocabItemId: "vocab:nope:noun", correct: true, source: "typed" });
    expect(res).toEqual({ recorded: false, reason: 'Unknown vocab item id: "vocab:nope:noun"' });
    expect(await listVocabFacts(pool, userId)).toHaveLength(0);
  });
});
