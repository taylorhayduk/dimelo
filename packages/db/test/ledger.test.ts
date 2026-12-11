import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type pg from "pg";
import { appendFacts, createPool, listFacts, migrate, resetFacts } from "../src/index.js";
import { anyVocabItemId, createTestDatabase, factInput, insertUser, type TestDatabase } from "@dimelo/testkit";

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
  itemId = await anyVocabItemId();
});
afterAll(async () => {
  await pool.end();
  await tdb.drop();
});

describe("migrate", () => {
  it("is safe to run again on an up-to-date database", async () => {
    expect(await migrate(tdb.url)).toEqual([]);
  });

  it("keeps the corpus out of Postgres: app tables are facts, attempts, attempt events, AI spend, practice rounds' written cards and agent lessons", async () => {
    const { rows } = await pool.query(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'
         AND table_name NOT IN ('user', 'session', 'account', 'verification', 'schema_migrations') ORDER BY 1`,
    );
    expect(rows.map((r) => r.table_name)).toEqual(["ai_usage", "attempt_events", "attempts", "cards", "facts", "lesson_results", "lesson_runs", "lessons", "rounds"]);
  });
});

describe("facts ledger", () => {
  it("appends one attempt's facts together and lists them per user in ledger order", async () => {
    const attemptId = crypto.randomUUID();
    const [a, b] = await appendFacts(pool, [
      factInput({ userId, attemptId, itemId, skill: "recall", correct: true }),
      factInput({ userId, attemptId, itemId, skill: "agreement", correct: false, errorTags: ["es:gender:adj-agreement"] }),
    ]);
    await appendFacts(pool, [factInput({ userId: otherUser, itemId })]);

    const facts = await listFacts(pool, userId);
    expect(facts.map((f) => f.id)).toEqual([a.id, b.id]);
    expect(facts[1]).toMatchObject({
      attemptId, corpus: "es", itemId, skill: "agreement", correct: false,
      errorTags: ["es:gender:adj-agreement"], score: null, grader: "manual",
    });
  });

  it("writes an attempt all or nothing", async () => {
    const before = (await listFacts(pool, userId)).length;
    await expect(
      appendFacts(pool, [factInput({ userId, itemId }), factInput({ userId: "nobody", itemId })]),
    ).rejects.toThrow(/foreign key/);
    expect(await listFacts(pool, userId)).toHaveLength(before);
  });

  it("refuses UPDATE", async () => {
    await expect(pool.query("UPDATE facts SET correct = NOT correct")).rejects.toThrow(/append-only/);
  });

  it("refuses DELETE without the reset opt-in", async () => {
    await expect(pool.query("DELETE FROM facts")).rejects.toThrow(/append-only/);
  });

  it("refuses TRUNCATE", async () => {
    await expect(pool.query("TRUNCATE facts")).rejects.toThrow(/append-only/);
  });

  // Item ids, skills and tags are checked against the corpus in code, not by Postgres.
  // The database only guards shape: corpus = item id prefix, score in 0..1, known users.
  it("rejects a corpus that doesn't match the item id, an out-of-range score, or an unknown user", async () => {
    await expect(appendFacts(pool, [factInput({ userId, itemId: "nocorpus" })])).rejects.toThrow(/check constraint/);
    await expect(appendFacts(pool, [factInput({ userId, itemId, score: 1.5 })])).rejects.toThrow(/check constraint/);
    await expect(appendFacts(pool, [factInput({ userId: "nobody", itemId })])).rejects.toThrow(/foreign key/);
  });

  it("resetFacts deletes only that user's facts", async () => {
    const otherBefore = (await listFacts(pool, otherUser)).length;
    expect(await resetFacts(pool, userId)).toBe(2);
    expect(await listFacts(pool, userId)).toEqual([]);
    expect((await listFacts(pool, otherUser)).length).toBe(otherBefore);
  });

  it("does not leave the delete opt-in on for the next query on the same connection", async () => {
    await appendFacts(pool, [factInput({ userId, itemId })]);
    await resetFacts(pool, otherUser);
    await expect(pool.query("DELETE FROM facts")).rejects.toThrow(/append-only/);
  });
});
