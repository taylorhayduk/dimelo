import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type pg from "pg";
import { appendVocabFact, createPool, listVocabFacts, migrate, resetVocabFacts } from "../src/index.js";
import { anyVocabItemId, createTestDatabase, insertUser, type TestDatabase } from "@dimelo/testkit";

let tdb: TestDatabase;
let pool: pg.Pool;
let userId: string;
let otherUser: string;
let itemId: string;

beforeAll(async () => {
  tdb = await createTestDatabase();
  pool = createPool(tdb.url);
  userId = await insertUser(pool);
  otherUser = await insertUser(pool);
  itemId = await anyVocabItemId(pool);
});
afterAll(async () => {
  await pool.end();
  await tdb.drop();
});

describe("migrate", () => {
  it("is safe to run again on an up-to-date database", async () => {
    expect(await migrate(tdb.url)).toEqual([]);
  });

  it("keeps the corpus out of Postgres: facts only, no corpus table", async () => {
    const { rows } = await pool.query(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name LIKE 'vocab%' ORDER BY 1",
    );
    expect(rows.map((r) => r.table_name)).toEqual(["vocab_facts"]);
  });
});

describe("vocab_facts ledger", () => {
  it("appends facts and lists them per user in ledger order", async () => {
    const a = await appendVocabFact(pool, { userId, vocabItemId: itemId, correct: false, source: "typed" });
    const b = await appendVocabFact(pool, { userId, vocabItemId: itemId, correct: true, source: "spoken" });
    await appendVocabFact(pool, { userId: otherUser, vocabItemId: itemId, correct: true, source: "typed" });

    const facts = await listVocabFacts(pool, userId);
    expect(facts.map((f) => f.id)).toEqual([a.id, b.id]);
    expect(facts.map((f) => f.correct)).toEqual([false, true]);
  });

  it("refuses UPDATE", async () => {
    await expect(pool.query("UPDATE vocab_facts SET correct = NOT correct")).rejects.toThrow(/append-only/);
  });

  it("refuses DELETE without the reset opt-in", async () => {
    await expect(pool.query("DELETE FROM vocab_facts")).rejects.toThrow(/append-only/);
  });

  it("refuses TRUNCATE", async () => {
    await expect(pool.query("TRUNCATE vocab_facts")).rejects.toThrow(/append-only/);
  });

  // Word ids are checked against the in-code corpus by the web service and the
  // recordVocabFact task, not by Postgres. The database only refuses empty ids.
  it("rejects facts with an empty word id or an unknown user", async () => {
    await expect(
      appendVocabFact(pool, { userId, vocabItemId: "", correct: true, source: "typed" }),
    ).rejects.toThrow(/check constraint/);
    await expect(
      appendVocabFact(pool, { userId: "nobody", vocabItemId: itemId, correct: true, source: "typed" }),
    ).rejects.toThrow(/foreign key/);
  });

  it("resetVocabFacts deletes only that user's facts", async () => {
    const otherBefore = (await listVocabFacts(pool, otherUser)).length;
    expect(await resetVocabFacts(pool, userId)).toBe(2);
    expect(await listVocabFacts(pool, userId)).toEqual([]);
    expect((await listVocabFacts(pool, otherUser)).length).toBe(otherBefore);
  });

  it("does not leave the delete opt-in on for the next query on the same connection", async () => {
    await appendVocabFact(pool, { userId, vocabItemId: itemId, correct: true, source: "typed" });
    await resetVocabFacts(pool, otherUser);
    await expect(pool.query("DELETE FROM vocab_facts")).rejects.toThrow(/append-only/);
  });
});
