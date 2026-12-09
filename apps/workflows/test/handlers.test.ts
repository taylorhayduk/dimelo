// Task bodies as plain functions, against a throwaway database. No SDK involved.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type pg from "pg";
import { createPool, createRound, insertCards, listCards, listFacts } from "@dimelo/db";
import { cardRecord, wordCard } from "@dimelo/corpus";
import { fakeProviders } from "../src/providers/index.js";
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

  it("generateCards writes every phrase and sentence card in a round once, falling back to word cards", async () => {
    const userId = await insertUser(pool);
    const specs = [
      { position: 0, kind: "probe", direction: "en-es", length: "word", targets: ["es:vocab:casa:noun"], why: { kind: "probe" } },
      { position: 1, kind: "review", direction: "en-es", length: "phrase", targets: ["es:vocab:casa:noun"], why: { kind: "review" } },
      { position: 2, kind: "drill", direction: "en-es", length: "phrase", targets: ["es:vocab:hablar:verb", "es:gram:imperfect"], why: { kind: "drill" } },
      { position: 3, kind: "learn", direction: "es-en", length: "phrase", targets: ["es:vocab:ya:adverb"], why: { kind: "learn" } },
    ];
    const round = await createRound(pool, { userId, settings: { direction: "en-es", focus: "mix" }, specs });
    // The web service wrote the single-word card already.
    await insertCards(pool, round, [{ position: 0, card: cardRecord(wordCard("es:vocab:casa:noun", "en-es")!, specs[0], "word@1") }]);

    const res = await generateCards(pool, fakeProviders(), { roundId: round.id });
    expect(res).toEqual({ roundId: round.id, written: 3, fallback: 0, writer: "fake@1" });
    const cards = await listCards(pool, round.id);
    expect(cards.map((c) => [c.position, c.card.writer])).toEqual([[0, "word@1"], [1, "fake@1"], [2, "fake@1"], [3, "fake@1"]]);
    expect(cards[1].card).toMatchObject({ prompt: "the house", reference: "la casa", why: "review", length: "phrase" });
    expect(cards[3].card).toMatchObject({ direction: "es-en", items: [{ skill: "recognize" }] });

    expect(await generateCards(pool, fakeProviders(), { roundId: round.id })).toMatchObject({ written: 0, fallback: 0 });
    expect(await listCards(pool, round.id)).toHaveLength(4);

    // A writer that can't write anything (a model reply that fails validation): word cards instead.
    const other = await createRound(pool, { userId, settings: {}, specs: specs.slice(1, 2) });
    const broken = { ...fakeProviders(), writer: { name: "broken", write: async (s: unknown[]) => s.map(() => null) } };
    expect(await generateCards(pool, broken, { roundId: other.id })).toMatchObject({ written: 0, fallback: 1 });
    expect((await listCards(pool, other.id))[0].card).toMatchObject({ writer: "fallback@1", prompt: "house", length: "word" });
  });
});
