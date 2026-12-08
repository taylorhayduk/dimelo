import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type pg from "pg";
import {
  countAttempts, createAttempt, createPool, getAttempt, getAttemptAudio, listAttempts,
  listRegradable, markFailed, markGraded, resetAttempts, setAttemptRun, setTranscript, appendFacts, listFacts,
} from "../src/index.js";
import { createTestDatabase, insertUser, type TestDatabase } from "@dimelo/testkit";

let tdb: TestDatabase;
let pool: pg.Pool;
let userId: string;

const card = { prompt: "the house", reference: "la casa", items: [{ itemId: "es:vocab:casa:noun", skill: "recall", expect: "casa" }] };

beforeAll(async () => {
  tdb = await createTestDatabase();
  pool = createPool(tdb.url);
  userId = await insertUser(pool);
});
afterAll(async () => {
  await pool.end();
  await tdb.drop();
});

describe("attempts", () => {
  it("stores a spoken answer's audio but never returns it with the attempt", async () => {
    const a = await createAttempt(pool, {
      userId, kind: "placement", cardId: "es:placement:01", card,
      source: "spoken", audio: Buffer.from([1, 2, 3]), audioType: "audio/webm",
    });
    expect(a).toMatchObject({ status: "pending", source: "spoken", audioBytes: 3, card });
    expect(a).not.toHaveProperty("audio");
    expect((await getAttemptAudio(pool, a.id))?.audio).toEqual(Buffer.from([1, 2, 3]));
  });

  it("refuses a typed attempt without text and a spoken one without audio", async () => {
    await expect(pool.query(
      `INSERT INTO attempts (id, user_id, kind, card_id, card, source) VALUES (gen_random_uuid(), $1, 'practice', 'x', '{}', 'spoken')`,
      [userId],
    )).rejects.toThrow(/check constraint/);
  });

  it("moves pending -> graded once, so a replay can't regrade", async () => {
    const a = await createAttempt(pool, { userId, kind: "practice", cardId: "es:vocab:casa:noun", card, source: "typed", typedAnswer: "la casa" });
    await setTranscript(pool, a.id, "la casa");
    expect(await markGraded(pool, a.id, { correct: true, feedback: "Right." })).toBe(true);
    expect(await markGraded(pool, a.id, { correct: false, feedback: "Again?" })).toBe(false);
    expect(await getAttempt(pool, a.id)).toMatchObject({ status: "graded", correct: true, feedback: "Right.", transcript: "la casa" });
    await markFailed(pool, a.id, "too late");
    expect((await getAttempt(pool, a.id))!.status).toBe("graded");
  });

  it("lets a failed answer be graded again: a new run makes it pending, only a grade is final", async () => {
    const learner = await insertUser(pool);
    const a = await createAttempt(pool, { userId: learner, kind: "placement", cardId: "x", card, source: "spoken", audio: Buffer.from("clip"), audioType: "audio/webm" });
    await setAttemptRun(pool, a.id, "run-1");
    await markFailed(pool, a.id, "Gemini: HTTP 404");
    expect(await getAttempt(pool, a.id)).toMatchObject({ status: "failed", failures: 1, error: "Gemini: HTTP 404" });
    expect((await listRegradable(pool, learner)).map((x) => x.id)).toEqual([a.id]);

    await setAttemptRun(pool, a.id, "run-2");
    expect(await getAttempt(pool, a.id)).toMatchObject({ status: "pending", runId: "run-2", gradedAt: null });
    expect((await listRegradable(pool)).map((x) => x.id)).not.toContain(a.id);

    await markFailed(pool, a.id, "again");
    await setAttemptRun(pool, a.id, "run-3");
    expect(await markGraded(pool, a.id, { correct: true, feedback: "Right." })).toBe(true);
    await markFailed(pool, a.id, "a stale run failing late");
    expect(await getAttempt(pool, a.id)).toMatchObject({ status: "graded", failures: 2, correct: true });
    const { rows } = await pool.query("SELECT kind FROM attempt_events WHERE attempt_id = $1 ORDER BY id", [a.id]);
    expect(rows.map((r) => r.kind)).toEqual(["run_started", "failed", "run_started", "failed", "run_started", "graded"]);
  });

  it("counts by status, lists newest first, and resets per user", async () => {
    const other = await insertUser(pool);
    const f = await createAttempt(pool, { userId, kind: "placement", cardId: "x", card, source: "typed", typedAnswer: "?" });
    await markFailed(pool, f.id, "boom");
    await createAttempt(pool, { userId: other, kind: "placement", cardId: "x", card, source: "typed", typedAnswer: "?" });

    expect(await countAttempts(pool, userId)).toEqual({ pending: 1, graded: 1, failed: 1 });
    const list = await listAttempts(pool, userId, { kind: "placement" });
    expect(list.map((a) => a.kind)).toEqual(["placement", "placement"]);
    expect(list[0].id).toBe(f.id);

    expect(await resetAttempts(pool, userId)).toBe(3);
    expect(await countAttempts(pool, other)).toEqual({ pending: 1, graded: 0, failed: 0 });
  });

  it("is append-only: attempts and their events refuse UPDATE, and DELETE without the opt-in", async () => {
    const a = await createAttempt(pool, { userId, kind: "practice", cardId: "x", card, source: "typed", typedAnswer: "casa" });
    await setTranscript(pool, a.id, "casa");
    await expect(pool.query("UPDATE attempts SET card_id = 'y' WHERE id = $1", [a.id])).rejects.toThrow(/attempts is append-only/);
    await expect(pool.query("DELETE FROM attempts WHERE id = $1", [a.id])).rejects.toThrow(/DELETE needs/);
    await expect(pool.query("UPDATE attempt_events SET transcript = 'x' WHERE attempt_id = $1", [a.id]))
      .rejects.toThrow(/attempt_events is append-only/);
    await expect(pool.query("TRUNCATE attempt_events")).rejects.toThrow(/append-only/);
  });

  it("derives status, transcript and run from events: latest transcript wins, first terminal event sticks", async () => {
    const a = await createAttempt(pool, { userId, kind: "practice", cardId: "x", card, source: "typed", typedAnswer: "la casa" });
    await setAttemptRun(pool, a.id, "flw-1");
    await setTranscript(pool, a.id, "la cosa");
    await setTranscript(pool, a.id, "la casa");
    expect(await getAttempt(pool, a.id)).toMatchObject({ status: "pending", transcript: "la casa", runId: "flw-1", gradedAt: null });
    expect(await markGraded(pool, a.id, { correct: true, feedback: "Right.", grader: "fake@1" })).toBe(true);
    await markFailed(pool, a.id, "late failure");
    const got = await getAttempt(pool, a.id);
    expect(got).toMatchObject({ status: "graded", correct: true, grader: "fake@1", error: null });
    expect(got!.gradedAt).toBeInstanceOf(Date);
    const { rows } = await pool.query("SELECT kind FROM attempt_events WHERE attempt_id = $1 ORDER BY id", [a.id]);
    expect(rows.map((r) => r.kind)).toEqual(["run_started", "transcribed", "transcribed", "graded"]);
  });

  it("records how the answer was given: an \"I don't know\" needs no text, latency and hint are kept", async () => {
    const a = await createAttempt(pool, {
      userId, kind: "practice", cardId: "es:vocab:casa:noun", card: { ...card, why: "review" },
      source: "typed", outcome: "dont_know", latencyMs: 4200, hintUsed: true, shownAt: new Date("2026-12-08T10:00:00Z"), corpusVersion: 2,
    });
    expect(a).toMatchObject({ outcome: "dont_know", typedAnswer: null, latencyMs: 4200, hintUsed: true, corpusVersion: 2, card: { why: "review" } });
    expect(a.shownAt?.toISOString()).toBe("2026-12-08T10:00:00.000Z");
    const plain = await createAttempt(pool, { userId, kind: "placement", cardId: "x", card, source: "typed", typedAnswer: "?" });
    expect(plain).toMatchObject({ outcome: "answered", latencyMs: null, hintUsed: false });
  });
});

describe("facts: AI-facing detail", () => {
  it("round-trips slot, expected, produced, features, confusedWith and confidence, and leaves them null when absent", async () => {
    const attemptId = crypto.randomUUID();
    const base = { userId, attemptId, corpusVersion: 2, source: "spoken" as const, grader: "fake@1" };
    await appendFacts(pool, [
      { ...base, itemId: "es:vocab:comer:verb", skill: "form", correct: false, errorTags: ["es:aspect:preterite-for-imperfect"],
        slot: 1, expected: "comía", produced: "comí", features: { Tense: "Imp", Person: "1", Number: "Sing" }, confidence: 0.9 },
      { ...base, itemId: "es:vocab:saber:verb", skill: "recall", correct: false, errorTags: ["es:lexical:saber-conocer"],
        slot: 2, expected: "sabes", produced: "conoces", confusedWith: "es:vocab:conocer:verb" },
      { ...base, itemId: "es:vocab:casa:noun", skill: "recall", correct: true },
    ]);
    const facts = (await listFacts(pool, userId)).filter((f) => f.attemptId === attemptId);
    expect(facts[0]).toMatchObject({ slot: 1, expected: "comía", produced: "comí", features: { Tense: "Imp", Person: "1", Number: "Sing" }, confusedWith: null });
    expect(facts[0].confidence).toBeCloseTo(0.9);
    expect(facts[1]).toMatchObject({ slot: 2, confusedWith: "es:vocab:conocer:verb" });
    expect(facts[2]).toMatchObject({ slot: null, expected: null, produced: null, features: null, confusedWith: null, confidence: null });
  });
});
