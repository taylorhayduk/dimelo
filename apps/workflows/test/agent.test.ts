// The lesson agent: the loop, its tools and limits, the keyless model, the Gemini
// adapter against recorded replies, and the buildLesson handler against Postgres.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type pg from "pg";
import { createLesson, createPool, getLesson } from "@dimelo/db";
import { createTestDatabase, factInput, insertUser, type TestDatabase } from "@dimelo/testkit";
import type { WeakSpot } from "@dimelo/fold";
import { cleanMarkdown, fakeLessonModel, fakeSearch, LIMITS, runLessonAgent, type LessonModel, type ToolDeps } from "../src/agent.js";
import { geminiLessonModel, geminiSearch } from "../src/providers/gemini.js";
import { lessonAgentFromEnv, memorySpendGuard } from "../src/providers/index.js";
import { buildLesson } from "../src/handlers.js";

const spot = (itemId: string, misses = 2): WeakSpot => ({
  itemId, attempts: 3, misses, lastCorrect: false, lastSeen: "2026-12-10T12:00:00.000Z", errorTags: [], recentMisses: [{ expected: null, produced: "museo" }],
});
const deps = (spots: WeakSpot[] = [spot("es:vocab:casa:noun"), spot("es:gram:ser-identity", 1)]): ToolDeps => ({ weakSpots: async (n) => spots.slice(0, n), search: fakeSearch });

/** A model that plays back a fixed list of replies and records what it was shown. */
function scripted(...replies: Awaited<ReturnType<LessonModel["next"]>>[]) {
  const seen: { final: boolean; messages: number }[] = [];
  const model: LessonModel = { name: "scripted", async next({ messages, final }) { seen.push({ final, messages: messages.length }); return replies.shift() ?? { text: "# Done" }; } };
  return { model, seen };
}

describe("runLessonAgent", () => {
  it("keyless: the scripted agent calls each tool in turn, then writes from the results", async () => {
    const out = await runLessonAgent(fakeLessonModel(), deps());
    expect(out.trace.map((s) => s.tool)).toEqual(["getWeakSpots", "lookupCorpus", "webSearch"]);
    expect(out.trace[0].summary).toBe("2 weak spots");
    expect(out.markdown).toMatch(/^# Your lesson: 2 things to fix/);
    expect(out.markdown).toContain("## la casa");
    expect(out.markdown).toContain("You said *museo*");
    expect(out.model).toBe("fake@1");
  });

  it("with no weak spots, stops after one tool call and says so", async () => {
    const out = await runLessonAgent(fakeLessonModel(), deps([]));
    expect(out.trace.map((s) => s.tool)).toEqual(["getWeakSpots"]);
    expect(out.markdown).toMatch(/Nothing to fix yet/);
  });

  it("hands bad calls back as errors the model can read, and caps searches", async () => {
    const search = { name: "webSearch", args: { query: "ser vs estar" } };
    const { model } = scripted(
      { calls: [{ name: "deleteEverything", args: {} }, { name: "lookupCorpus", args: { itemIds: "casa" } }] },
      { calls: [search, search, search] },
    );
    const out = await runLessonAgent(model, deps());
    expect(out.trace.map((s) => s.summary)).toEqual([
      "error: There's no tool called deleteEverything.",
      "error: itemIds must be a non-empty array of item ids.",
      "0 sources", "0 sources", `error: Search limit reached (${LIMITS.maxSearches}). Write the lesson with what you have.`,
    ]);
  });

  it("a failed web search comes back as a tool error, and the lesson still gets written", async () => {
    const { model } = scripted({ calls: [{ name: "webSearch", args: { query: "ser vs estar" } }] }, { text: "# Still here" });
    const out = await runLessonAgent(model, { ...deps(), search: { search: async () => { throw new Error("Gemini: HTTP 429: quota"); } } });
    expect(out.trace[0].summary).toMatch(/^error: Web search failed: Gemini: HTTP 429/);
    expect(out.markdown).toBe("# Still here");
  });

  it("switches tools off on the last turn, so it always ends with a lesson", async () => {
    const loop = { calls: [{ name: "getWeakSpots", args: {} }] };
    const { model, seen } = scripted(...Array.from({ length: LIMITS.maxTurns }, () => ({ ...loop, text: "# Forced\n\nok" })));
    const out = await runLessonAgent(model, deps());
    expect(seen.map((s) => s.final)).toEqual([...Array(LIMITS.maxTurns - 1).fill(false), true]);
    expect(out.trace).toHaveLength(LIMITS.maxTurns - 1);
    expect(out.markdown).toBe("# Forced\n\nok");
  });

  it("runs every model turn and tool call through step, with distinct names", async () => {
    const names: string[] = [];
    await runLessonAgent(fakeLessonModel(), deps(), { step: (name, fn, args) => { names.push(name); return fn(...args); } });
    expect(names).toEqual(["think-1", "tool-1-1-getWeakSpots", "think-2", "tool-2-1-lookupCorpus", "think-3", "tool-3-1-webSearch", "think-4"]);
  });
});

describe("cleanMarkdown", () => {
  it("unwraps a code fence and drops HTML", () => {
    expect(cleanMarkdown("```markdown\n# Hi <script>alert(1)</script>\n```")).toBe("# Hi alert(1)");
  });
});

// ---- Gemini, against recorded replies --------------------------------------------

function recorder(...replies: unknown[]) {
  const sent: any[] = [];
  const fetch = (async (_url: string | URL, init?: RequestInit) => {
    sent.push(JSON.parse(String(init?.body)));
    return new Response(JSON.stringify(replies.shift()), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof globalThis.fetch;
  return { fetch, sent };
}
const usage = { promptTokenCount: 800, candidatesTokenCount: 120, thoughtsTokenCount: 30 };
const limits = { maxOutputTokens: 1200, maxAudioBytes: 1_000_000 };

describe("Gemini lesson model", () => {
  it("parses function calls, echoes the model turn verbatim, and turns tools off at the end", async () => {
    const callTurn = { role: "model", parts: [{ functionCall: { name: "getWeakSpots", args: { limit: 3 } }, thoughtSignature: "sig-1" }] };
    const { fetch, sent } = recorder(
      { candidates: [{ content: callTurn, finishReason: "STOP" }], usageMetadata: usage },
      { candidates: [{ content: { role: "model", parts: [{ text: "# Lesson\n\nHola." }] }, finishReason: "STOP" }], usageMetadata: usage },
    );
    const guard = memorySpendGuard(1);
    const model = geminiLessonModel({ apiKey: "k", model: "gemini-3.5-flash-lite", guard, limits, fetch }, 2400);
    const out = await runLessonAgent(model, deps());
    expect(out.markdown).toBe("# Lesson\n\nHola.");
    expect(out.trace).toEqual([expect.objectContaining({ tool: "getWeakSpots", args: { limit: 3 }, summary: "2 weak spots" })]);
    expect(sent[0].tools[0].functionDeclarations.map((d: { name: string }) => d.name)).toEqual(["getWeakSpots", "lookupCorpus", "webSearch"]);
    expect(sent[0].generationConfig.maxOutputTokens).toBe(2400);
    expect(sent[1].contents[1]).toEqual(callTurn); // thought signature goes back untouched
    expect(sent[1].contents[2].parts[0].functionResponse.name).toBe("getWeakSpots");
    expect(guard.log.map((u) => u.purpose)).toEqual(["lesson", "lesson"]);
  });

  it("search: grounds with Google Search, keeps https sources, and bills the queries", async () => {
    const { fetch, sent } = recorder({
      candidates: [{
        content: { role: "model", parts: [{ text: "Use ser for what something is: Es mi casa." }] }, finishReason: "STOP",
        groundingMetadata: { webSearchQueries: ["ser vs estar"], groundingChunks: [{ web: { uri: "https://example.org/a", title: "A" } }, { web: { uri: "https://example.org/a", title: "A" } }, { web: { uri: "javascript:x", title: "bad" } }] },
      }],
      usageMetadata: usage,
    });
    const guard = memorySpendGuard(1);
    const r = await geminiSearch({ apiKey: "k", model: "gemini-3.5-flash-lite", guard, limits, fetch }).search("ser vs estar");
    expect(sent[0].tools).toEqual([{ google_search: {} }]);
    expect(r).toEqual({ summary: "Use ser for what something is: Es mi casa.", sources: [{ title: "A", url: "https://example.org/a" }] });
    expect(guard.log[0]).toMatchObject({ purpose: "search", searches: 1 });
  });

  it("keyless by default; Gemini needs its key", () => {
    expect(lessonAgentFromEnv({}).model.name).toBe("fake@1");
    expect(() => lessonAgentFromEnv({ AI_PROVIDER: "gemini" }, { guard: memorySpendGuard(1) })).toThrow(/GEMINI_API_KEY/);
  });
});

// ---- the handler, against Postgres ----------------------------------------------------

describe("buildLesson handler", () => {
  let tdb: TestDatabase;
  let pool: pg.Pool;
  beforeAll(async () => { tdb = await createTestDatabase(); pool = createPool(tdb.url); });
  afterAll(async () => { await pool.end(); await tdb.drop(); });

  it("writes a lesson from the learner's own ledger, once", async () => {
    const userId = await insertUser(pool);
    const attempt = () => crypto.randomUUID();
    const { appendFacts } = await import("@dimelo/db");
    await appendFacts(pool, [
      factInput({ userId, attemptId: attempt(), itemId: "es:vocab:casa:noun", skill: "recall", correct: false }),
      factInput({ userId, attemptId: attempt(), itemId: "es:vocab:casa:noun", skill: "recall", correct: false }),
    ]);
    const lesson = await createLesson(pool, userId);
    expect(lesson.status).toBe("writing");

    const agent = { model: fakeLessonModel(), search: fakeSearch };
    expect(await buildLesson(pool, agent, lesson.id)).toMatchObject({ done: true, steps: 3, model: "fake@1" });
    const saved = await getLesson(pool, lesson.id, userId);
    expect(saved).toMatchObject({ status: "done", model: "fake@1" });
    expect(saved!.markdown).toContain("la casa");
    expect(saved!.trace.map((s) => s.tool)).toEqual(["getWeakSpots", "lookupCorpus", "webSearch"]);

    // Flow rule: only ctx calls may be awaited. A pool that refuses queries outside a step catches a slip.
    const lesson2 = await createLesson(pool, userId);
    let inStep = 0;
    const strict = new Proxy(pool, { get: (t, k) => (k === "query" && !inStep ? () => { throw new Error("database query outside a step"); } : Reflect.get(t, k, t)) });
    const names: string[] = [];
    const step = async (name: string, fn: (...a: any[]) => Promise<any>, args: unknown[]) => { names.push(name); inStep++; try { return await fn(...args); } finally { inStep--; } };
    await buildLesson(strict as pg.Pool, agent, lesson2.id, step as never);
    expect(names[0]).toBe("load");
    expect(names.at(-1)).toBe("save");
    expect((await getLesson(pool, lesson2.id))!.status).toBe("done");

    // A replay finds the result and changes nothing.
    expect(await buildLesson(pool, agent, lesson.id)).toMatchObject({ done: true, steps: 3 });
    await expect(pool.query("UPDATE lesson_results SET markdown = 'x'")).rejects.toThrow(/append-only/);
  });
});
