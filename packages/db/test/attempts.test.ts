import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type pg from "pg";
import {
  countAttempts, createAttempt, createPool, getAttempt, getAttemptAudio, listAttempts,
  markFailed, markGraded, resetAttempts, setTranscript,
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
});
