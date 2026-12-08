// gradeAnswer end to end, in-process: attempt row -> transcribe -> grade -> facts.
// Uses the fake provider and a fake FlowContext; nothing talks to Render.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type pg from "pg";
import { createAttempt, createPool, getAttempt, listFacts, type AttemptCard } from "@dimelo/db";
import { getPlacementSentence } from "@dimelo/corpus";
import { createTestDatabase, fakeFlowContext, insertUser, type TestDatabase } from "@dimelo/testkit";
import { fakeGrader, fakeTranscriber } from "../src/providers/index.js";

let tdb: TestDatabase;
let pool: pg.Pool;
let tasks: typeof import("../src/tasks.js");

const s = getPlacementSentence("es:placement:20")!; // B2: "Si tuviera más tiempo..."
const card: AttemptCard = { prompt: s.en, reference: s.es, level: s.level, items: s.items };

beforeAll(async () => {
  tdb = await createTestDatabase();
  pool = createPool(tdb.url);
  process.env.DATABASE_URL = tdb.url;
  process.env.FAKE_LATENCY_MS = "0";
  tasks = await import("../src/tasks.js");
});
afterAll(async () => {
  await tasks.closeDb();
  await pool.end();
  await tdb.drop();
});

describe("fake provider", () => {
  it("grades by finding each item's expected text, accents and case ignored", async () => {
    const g = await fakeGrader().grade({ transcript: "SI TUVIERA mas tiempo me quedaria aqui un ano", card });
    expect(g.correct).toBe(false);
    const byId = Object.fromEntries(g.checks.map((c) => [c.itemId, c]));
    expect(byId["es:gram:si-unreal-present"].correct).toBe(true);
    expect(byId["es:vocab:entero:adjective"]).toMatchObject({ correct: false, errorTags: ["es:lexical:not-said"] });
    expect(g.feedback).toContain(s.es);
  });

  it("transcribes the same attempt the same way every time, and a stronger learner misses less", async () => {
    const b1 = fakeTranscriber({ learnerLevel: "B1", latencyMs: "0" });
    const c1 = fakeTranscriber({ learnerLevel: "C1", latencyMs: "0" });
    const audio = Buffer.alloc(1);
    let b1Right = 0, c1Right = 0;
    for (let i = 0; i < 40; i++) {
      const attemptId = `00000000-0000-0000-0000-${String(i).padStart(12, "0")}`;
      const t = await b1.transcribe({ attemptId, audio, audioType: "audio/webm", card });
      expect(await b1.transcribe({ attemptId, audio, audioType: "audio/webm", card })).toBe(t);
      if ((await fakeGrader().grade({ transcript: t, card })).correct) b1Right++;
      const t2 = await c1.transcribe({ attemptId, audio, audioType: "audio/webm", card });
      if ((await fakeGrader().grade({ transcript: t2, card })).correct) c1Right++;
    }
    expect(c1Right).toBeGreaterThan(b1Right);
  });
});

describe("recordGrade", () => {
  it("copies each check's slot, expected/produced forms, features, confusion and confidence onto its fact", async () => {
    const { recordGrade } = await import("../src/handlers.js");
    const userId = await insertUser(pool);
    const sCard: AttemptCard = { prompt: "Do you know how to swim?", reference: "¿Sabes nadar?", items: [{ itemId: "es:vocab:saber:verb", skill: "recall", expect: "sabes" }] };
    const a = await createAttempt(pool, { userId, kind: "practice", cardId: "es:vocab:saber:verb", card: sCard, source: "typed", typedAnswer: "¿Conoces nadar?" });
    const res = await recordGrade(pool, a.id, {
      correct: false, feedback: "Use saber for skills.", grader: "test@1",
      checks: [{ itemId: "es:vocab:saber:verb", skill: "recall", correct: false, errorTags: ["es:lexical:saber-conocer"],
        slot: 0, expected: "sabes", produced: "conoces", confusedWith: "es:vocab:conocer:verb", features: { Person: "2" }, confidence: 0.75 }],
    });
    expect(res.recorded).toBe(true);
    const [f] = await listFacts(pool, userId);
    expect(f).toMatchObject({ slot: 0, expected: "sabes", produced: "conoces", confusedWith: "es:vocab:conocer:verb", features: { Person: "2" } });
    expect(f.confidence).toBeCloseTo(0.75);
    expect(await getAttempt(pool, a.id)).toMatchObject({ status: "graded", grader: "test@1" });
  });
});

describe("gradeAnswer flow", () => {
  it("is registered under the name the web service starts it by", () => {
    expect(tasks.gradeAnswer.name).toBe("gradeAnswer");
  });

  it("grades a typed answer into one fact per checked item and marks the attempt graded", async () => {
    const userId = await insertUser(pool);
    const a = await createAttempt(pool, { userId, kind: "placement", cardId: s.id, card, source: "typed", typedAnswer: s.es });
    const { ctx, stepNames } = fakeFlowContext({ flowRunId: "frn-1" });

    const res = await tasks.gradeAnswer.func(ctx as never, a.id);

    expect(stepNames()).toEqual(["transcribe", "grade", "record"]);
    expect(res).toMatchObject({ flowRunId: "frn-1", attemptId: a.id, correct: true, recorded: true });
    const facts = await listFacts(pool, userId);
    expect(facts.map((f) => f.itemId).sort()).toEqual(s.items.map((i) => i.itemId).sort());
    expect(facts.every((f) => f.correct && f.attemptId === a.id && f.source === "typed" && f.grader === "fake@1")).toBe(true);
    expect(await getAttempt(pool, a.id)).toMatchObject({ status: "graded", correct: true, feedback: "Spot on.", transcript: s.es });
  });

  it("grades a spoken answer from its clip and never writes facts twice on a replay", async () => {
    const userId = await insertUser(pool);
    const a = await createAttempt(pool, { userId, kind: "placement", cardId: s.id, card, source: "spoken", audio: Buffer.from("RIFF"), audioType: "audio/webm" });

    await tasks.gradeAnswer.func(fakeFlowContext().ctx as never, a.id);
    const again = await tasks.gradeAnswer.func(fakeFlowContext().ctx as never, a.id);

    expect(again).toMatchObject({ recorded: false, reason: "Already graded." });
    const facts = await listFacts(pool, userId);
    expect(facts).toHaveLength(s.items.length);
    expect(facts[0].grader).toBe("fake@1");
    expect((await getAttempt(pool, a.id))!.transcript).toBeTruthy();
  });

  it("retries a flaky transcription, and marks the attempt failed when it never works", async () => {
    const userId = await insertUser(pool);
    const flaky = await createAttempt(pool, { userId, kind: "practice", cardId: s.id, card, source: "typed", typedAnswer: s.es });
    expect(await tasks.gradeAnswer.func(fakeFlowContext({ failSteps: { transcribe: 2 } }).ctx as never, flaky.id)).toMatchObject({ recorded: true });

    const dead = await createAttempt(pool, { userId, kind: "practice", cardId: s.id, card, source: "typed", typedAnswer: s.es });
    const { ctx, stepNames } = fakeFlowContext({ failSteps: { transcribe: 9 } });
    expect(await tasks.gradeAnswer.func(ctx as never, dead.id)).toMatchObject({ failed: true });
    expect(stepNames()).toEqual(["transcribe", "markFailed"]);
    expect((await getAttempt(pool, dead.id))!.status).toBe("failed");
  });
});

describe("I don't know", () => {
  it("records a miss for every item without asking a model, typed or spoken", async () => {
    const userId = await insertUser(pool);
    for (const source of ["typed", "spoken"] as const) {
      const a = await createAttempt(pool, { userId, kind: "practice", cardId: s.id, card, source, outcome: "dont_know", latencyMs: 1800 });
      const { ctx, stepNames } = fakeFlowContext();
      expect(await tasks.gradeAnswer.func(ctx as never, a.id)).toMatchObject({ correct: false, recorded: true });
      expect(stepNames()).toEqual(["transcribe", "grade", "record"]);
      expect(await getAttempt(pool, a.id)).toMatchObject({ status: "graded", correct: false, grader: "rule@1", outcome: "dont_know", latencyMs: 1800 });
    }
    const facts = await listFacts(pool, userId);
    expect(facts).toHaveLength(s.items.length * 2);
    expect(facts.every((f) => !f.correct && f.produced === null && f.grader === "rule@1")).toBe(true);
  });
});

describe("gradeAnswerLocal (the flow's twin for render workflows dev)", () => {
  it("runs the same steps inline and retries a step per its policy", async () => {
    const { inlineFlowContext } = await import("../src/inline.js");
    let tries = 0;
    const ctx = inlineFlowContext("trn-x");
    expect(await ctx.step("s", () => (++tries < 3 ? Promise.reject(new Error("flaky")) : { at: new Date(0) }), { retry: { maxRetries: 2, waitDurationMs: 1 } }))
      .toEqual({ at: "1970-01-01T00:00:00.000Z" });
    await expect(ctx.step("s", () => { throw new Error("dead"); }, { retry: { maxRetries: 1, waitDurationMs: 1 } })).rejects.toThrow(/dead/);

    const userId = await insertUser(pool);
    const a = await createAttempt(pool, { userId, kind: "placement", cardId: s.id, card, source: "typed", typedAnswer: s.es });
    const { fakeTaskContext } = await import("@dimelo/testkit");
    const res = await tasks.gradeAnswerLocal.func(fakeTaskContext({ taskRunId: "trn-local" }).ctx, a.id);
    expect(res).toMatchObject({ flowRunId: "trn-local", correct: true, recorded: true });
  });
});

describe("real providers through the three steps (recorded replies, no network)", () => {
  const ok = (text: string, audioTokens = 0) => new Response(JSON.stringify({
    candidates: [{ content: { parts: [{ text }] }, finishReason: "STOP" }],
    usageMetadata: { promptTokenCount: 900 + audioTokens, candidatesTokenCount: 250, promptTokensDetails: audioTokens ? [{ modality: "AUDIO", tokenCount: audioTokens }] : [] },
  }), { status: 200 });
  const gradeJson = (extra: object = {}) => JSON.stringify({
    ...extra,
    checks: card.items.map((c, i) => c.itemId === "es:gram:imperfect-subjunctive-form"
      ? { itemId: c.itemId, skill: c.skill, slot: 0, expected: "tuviera", produced: "tenía", correct: false, errorTags: ["es:mood:subjunctive-needed"], confusedWith: null, features: "Mood=Sub|Tense=Imp", confidence: 0.8 }
      : { itemId: c.itemId, skill: c.skill, slot: i, expected: c.expect, produced: c.expect, correct: true, errorTags: [], confusedWith: null, features: "", confidence: 0.9 }),
    feedback: "Close! Say “tuviera” after “si” here.",
  });

  it("AI_PROVIDER=gemini: blind transcript, then a grade whose detail lands on the facts", async () => {
    const { providersFromEnv, memorySpendGuard } = await import("../src/providers/index.js");
    const { transcribeAttempt, gradeAttempt, recordGrade } = await import("../src/handlers.js");
    const replies = [ok("Si tenía más tiempo, eh, me quedaría aquí un año entero.", 160), ok(gradeJson())];
    const bodies: string[] = [];
    const fetch = (async (_u: unknown, init?: RequestInit) => { bodies.push(String(init?.body)); return replies.shift()!; }) as typeof globalThis.fetch;
    const guard = memorySpendGuard(1);
    const ai = providersFromEnv({ AI_PROVIDER: "gemini", GEMINI_API_KEY: "k" }, { guard, fetch });

    const userId = await insertUser(pool);
    const a = await createAttempt(pool, { userId, kind: "placement", cardId: s.id, card, source: "spoken", audio: Buffer.from("clip"), audioType: "audio/webm" });
    const { transcript, grade: heard } = await transcribeAttempt(pool, ai, a.id);
    expect(heard).toBeUndefined();
    expect(bodies[0]).not.toContain("tuviera");
    const grade = await gradeAttempt(pool, ai, a.id, transcript, heard);
    expect(grade.grader).toBe("gemini:gemini-3.5-flash-lite");
    expect((await recordGrade(pool, a.id, grade)).recorded).toBe(true);

    const subj = (await listFacts(pool, userId)).find((f) => f.itemId === "es:gram:imperfect-subjunctive-form")!;
    expect(subj).toMatchObject({ correct: false, expected: "tuviera", produced: "tenía", features: { Mood: "Sub", Tense: "Imp" }, slot: 0 });
    expect(guard.log.map((u) => u.purpose)).toEqual(["transcribe", "grade"]);
  });

  it("AI_PROVIDER=gemini-audio: one call, and the grade step reuses its grade", async () => {
    const { providersFromEnv, memorySpendGuard } = await import("../src/providers/index.js");
    const { transcribeAttempt, gradeAttempt } = await import("../src/handlers.js");
    let calls = 0;
    const fetch = (async () => { calls++; return ok(gradeJson({ transcript: "si tenía más tiempo me quedaría aquí un año entero" }), 160); }) as typeof globalThis.fetch;
    const ai = providersFromEnv({ AI_PROVIDER: "gemini-audio", GEMINI_API_KEY: "k" }, { guard: memorySpendGuard(1), fetch });

    const userId = await insertUser(pool);
    const a = await createAttempt(pool, { userId, kind: "practice", cardId: s.id, card, source: "spoken", audio: Buffer.from("clip"), audioType: "audio/webm" });
    const { transcript, grade: heard } = await transcribeAttempt(pool, ai, a.id);
    const grade = await gradeAttempt(pool, ai, a.id, transcript, heard);
    expect(calls).toBe(1);
    expect(grade.grader).toBe("gemini-audio:gemini-3.5-flash-lite");
    expect((await getAttempt(pool, a.id))!.transcript).toBe("si tenía más tiempo me quedaría aquí un año entero");
  });

  it("stops at the daily budget with a message the attempt keeps", async () => {
    const { providersFromEnv, memorySpendGuard } = await import("../src/providers/index.js");
    const { transcribeAttempt } = await import("../src/handlers.js");
    const fetch = (async () => { throw new Error("should not be called"); }) as typeof globalThis.fetch;
    const ai = providersFromEnv({ AI_PROVIDER: "gemini", GEMINI_API_KEY: "k" }, { guard: memorySpendGuard(0), fetch });
    const userId = await insertUser(pool);
    const a = await createAttempt(pool, { userId, kind: "practice", cardId: s.id, card, source: "spoken", audio: Buffer.from("clip"), audioType: "audio/webm" });
    await expect(transcribeAttempt(pool, ai, a.id)).rejects.toThrow(/switched off/);
  });
});
