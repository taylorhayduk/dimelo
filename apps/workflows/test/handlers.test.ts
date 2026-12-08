// Task bodies as plain functions, against a throwaway database. No SDK involved.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type pg from "pg";
import { createPool, listFacts } from "@dimelo/db";
import { anyVocabItemId, createTestDatabase, factInput, insertUser, type TestDatabase } from "@dimelo/testkit";
import { dbPing, generateCards, recordFacts } from "../src/handlers.js";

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
  it("dbPing reaches Postgres and reports the in-code corpora", async () => {
    const res = await dbPing(pool);
    expect(res.facts).toBe(0);
    expect(res.corpora.es.vocabItems).toBeGreaterThan(0);
    expect(res.now).toBeInstanceOf(Date);
  });

  it("recordFacts appends every fact of an attempt", async () => {
    const userId = await insertUser(pool);
    const itemId = await anyVocabItemId();
    const attemptId = crypto.randomUUID();
    const res = await recordFacts(pool, [
      factInput({ userId, attemptId, itemId, skill: "recall", correct: true, source: "spoken" }),
      factInput({ userId, attemptId, itemId, skill: "agreement", correct: false, errorTags: ["es:gender:adj-agreement"] }),
    ]);
    if (!res.recorded) throw new Error(res.reason);
    const facts = await listFacts(pool, userId);
    expect(facts.map((f) => f.id)).toEqual(res.factIds);
    expect(facts.map((f) => [f.skill, f.correct])).toEqual([["recall", true], ["agreement", false]]);
  });

  it.each([
    ["an unknown item id", { itemId: "es:vocab:nope:noun" }, /Unknown item id/],
    ["a skill the corpus doesn't declare", { skill: "telepathy" }, /Unknown skill "telepathy" for corpus es/],
    ["an error tag outside the corpus categories", { errorTags: ["es:vibes:off"] }, /Bad error tag "es:vibes:off"/],
    ["an error tag from another corpus", { errorTags: ["zh:gender:x"] }, /Bad error tag "zh:gender:x"/],
  ])("recordFacts rejects %s without writing or throwing", async (_label, override, reason) => {
    const userId = await insertUser(pool);
    const good = factInput({ userId });
    const res = await recordFacts(pool, [good, factInput({ userId, ...override })]);
    expect(res.recorded).toBe(false);
    if (!res.recorded) expect(res.reason).toMatch(reason);
    expect(await listFacts(pool, userId)).toHaveLength(0); // the valid fact isn't written either
  });

  it("recordFacts rejects an empty attempt", async () => {
    expect(await recordFacts(pool, [])).toEqual({ recorded: false, reason: "No facts to record." });
  });

  it("generateCards plans a deck from the user's facts, the same every time", async () => {
    const userId = await insertUser(pool);
    const itemId = await anyVocabItemId();
    await recordFacts(pool, [factInput({ userId, itemId, correct: false })]);
    const at = new Date(Date.now() + 60_000).toISOString();
    const deck = await generateCards(pool, { userId, at, size: 10 });
    expect(deck.facts).toBe(1);
    expect(deck.cards).toHaveLength(10);
    expect(deck.cards.find((c) => c.itemId === itemId)).toMatchObject({ kind: "learn", why: { kind: "learn" } });
    for (const c of deck.cards) expect(c.prompt).toBeTruthy();
    expect(await generateCards(pool, { userId, at, size: 10 })).toEqual(deck);
  });
});
