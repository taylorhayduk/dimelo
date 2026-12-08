// The daily spend guard and per-call caps.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type pg from "pg";
import { createPool } from "@dimelo/db";
import { createTestDatabase, type TestDatabase } from "@dimelo/testkit";
import { BudgetExceededError, checkClip, ClipTooLongError, costOf, limitsFromEnv, memorySpendGuard, pgSpendGuard } from "../src/providers/spend.js";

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

describe("costOf", () => {
  it("prices tokens per million and audio per minute, with billing minimums", () => {
    expect(costOf({ purpose: "grade", provider: "anthropic", model: "claude-haiku-5-5", inputTokens: 1_000_000, outputTokens: 1_000_000 })).toBeCloseTo(0.6);
    // Groq bills at least 10 s: a 4 s clip costs the same as 10 s.
    const g = (s: number) => costOf({ purpose: "transcribe", provider: "groq", model: "whisper-large-v3-turbo", audioSeconds: s });
    expect(g(4)).toBeCloseTo(g(10));
    expect(g(10)).toBeCloseTo((10 / 3600) * 0.04);
  });

  it("prices unknown models pessimistically", () => {
    const known = costOf({ purpose: "grade", provider: "gemini", model: "gemini-2.5-flash-lite", inputTokens: 1000, outputTokens: 300 });
    const unknown = costOf({ purpose: "grade", provider: "gemini", model: "gemini-99-mystery", inputTokens: 1000, outputTokens: 300 });
    expect(unknown).toBeGreaterThan(known * 10);
  });
});

describe("pgSpendGuard", () => {
  it("lets calls through until today's total reaches the budget, then stops them", async () => {
    const guard = pgSpendGuard(pool, 0.01);
    await guard.check();
    // $0.006 each: two calls pass the budget.
    const call = { purpose: "grade" as const, provider: "anthropic", model: "claude-haiku-5-5", inputTokens: 10_000, outputTokens: 10_000 };
    await guard.record(call);
    await guard.check();
    await guard.record(call);
    await expect(guard.check()).rejects.toBeInstanceOf(BudgetExceededError);
    await expect(guard.check()).rejects.toThrow(/AI_DAILY_BUDGET_USD/);
  });

  it("ignores yesterday's spend", async () => {
    await pool.query("UPDATE ai_usage SET created_at = now() - interval '1 day'");
    await pgSpendGuard(pool, 0.01).check();
  });

  it("is off entirely at a budget of 0", async () => {
    await expect(pgSpendGuard(pool, 0).check()).rejects.toThrow(/switched off/);
  });
});

describe("caps", () => {
  it("refuses an over-long clip before any call", () => {
    const limits = limitsFromEnv({ AI_MAX_AUDIO_BYTES: "100" });
    expect(() => checkClip(Buffer.alloc(101), limits)).toThrow(ClipTooLongError);
    expect(() => checkClip(Buffer.alloc(100), limits)).not.toThrow();
  });

  it("falls back to safe defaults for junk env values", () => {
    expect(limitsFromEnv({ AI_MAX_OUTPUT_TOKENS: "lots" }).maxOutputTokens).toBe(1200);
  });

  it("memory guard tracks spend for tests", async () => {
    const g = memorySpendGuard(1);
    await g.record({ purpose: "listen", provider: "gemini", model: "gemini-2.5-flash-lite", audioTokens: 160, inputTokens: 900, outputTokens: 250 });
    expect(g.spent()).toBeGreaterThan(0);
    expect(g.spent()).toBeLessThan(0.001);
  });
});
