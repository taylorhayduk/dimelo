// The front door, the placement script, and answers -> attempts -> gradeAnswer.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import type pg from "pg";
import { appendFacts, createPool, getAttempt, markFailed, markGraded } from "@dimelo/db";
import { corpora, getPlacementSentence } from "@dimelo/corpus";
import { createTestDatabase, factInput, insertUser, type TestDatabase } from "@dimelo/testkit";
import { createApp } from "../src/app.js";
import { placementLevel } from "../src/placement.js";
import { WorkflowsUnreachableError } from "../src/workflows.js";
import { headerAuth, recordingStartTask } from "./helpers.js";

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

const appWith = (fake = recordingStartTask()) => ({ ...fake, app: createApp({ pool, getUser: headerAuth, startTask: fake.startTask, startFlow: fake.startFlow }) });

describe("GET /", () => {
  it("sends a signed-out visitor to /login, a new learner to /welcome, anyone else to /progress", async () => {
    const { app } = appWith();
    await request(app).get("/").expect(302).expect("Location", "/login");
    const userId = await insertUser(pool);
    await request(app).get("/").set("x-test-user", userId).expect(302).expect("Location", "/welcome");
    await request(app).post("/api/attempts").set("x-test-user", userId).send({ cardId: "es:placement:01", answer: "hola" }).expect(202);
    await request(app).get("/").set("x-test-user", userId).expect(302).expect("Location", "/progress");
  });

  it("serves the login, welcome, practice and dev pages", async () => {
    for (const path of ["/login", "/welcome", "/practice", "/dev"]) await request(appWith().app).get(path).expect(200).expect("Content-Type", /html/);
  });
});

describe("GET /js/session.js", () => {
  it("serves the session reducer from packages/fold, types stripped, as a browser module", async () => {
    const res = await request(appWith().app).get("/js/session.js").expect(200).expect("Content-Type", /javascript/);
    expect(res.text).not.toMatch(/^export interface/m);
    const mod = await import(`data:text/javascript;base64,${Buffer.from(res.text).toString("base64")}`);
    let s = mod.startSession([{ itemId: "a", kind: "probe" }, { itemId: "b", kind: "learn" }]);
    s = mod.reduce(s, { type: "skipped", seq: 0 });
    expect(mod.current(s)).toMatchObject({ itemId: "a", correction: { of: 0 } });
    s = mod.reduce(s, { type: "acknowledged", seq: mod.current(s).seq });
    expect(mod.current(s)).toMatchObject({ itemId: "b" });
  });
});

describe("GET /api/placement", () => {
  it("serves words, then phrases, then sentences, without the answers", async () => {
    const res = await request(appWith().app).get("/api/placement").expect(200);
    expect(res.body).not.toHaveProperty("levels");
    expect(res.body.sentences[0]).toEqual({ id: "es:placement:01", stage: "word", level: "A1", en: "house" });
    expect(res.body.sentences.at(-1).stage).toBe("sentence");
    expect(JSON.stringify(res.body)).not.toContain(corpora.es.placement!.sentences.at(-1)!.es);
  });
});

describe("POST /api/attempts", () => {
  it("stores a spoken clip and starts gradeAnswer with only the attempt id", async () => {
    const userId = await insertUser(pool);
    const { app, calls } = appWith();
    const res = await request(app)
      .post("/api/attempts?cardId=es:placement:05")
      .set("x-test-user", userId)
      .set("content-type", "audio/webm;codecs=opus")
      .send(Buffer.from("fake-opus-bytes"))
      .expect(202);
    expect(calls).toEqual([{ name: "gradeAnswer", args: [res.body.attemptId], idempotencyKey: res.body.attemptId }]);
    const a = await getAttempt(pool, res.body.attemptId);
    expect(a).toMatchObject({ kind: "placement", source: "spoken", audioBytes: 15, status: "pending", runId: res.body.flowRunId });
    expect(a!.card.items).toEqual(getPlacementSentence("es:placement:05")!.items);
    expect(a!.card.why).toBe("placement");
  });

  it("accepts a typed answer to a practice card and checks the card's answer", async () => {
    const userId = await insertUser(pool);
    const res = await request(appWith().app).post("/api/attempts").set("x-test-user", userId)
      .send({ cardId: "es:vocab:casa:noun", answer: "casa" }).expect(202);
    const a = await getAttempt(pool, res.body.attemptId);
    expect(a).toMatchObject({ kind: "practice", source: "typed", typedAnswer: "casa" });
    expect(a!.card.items).toEqual([{ itemId: "es:vocab:casa:noun", skill: "recall", expect: "casa" }]);
  });

  it("records how a practice answer was given: latency, hint, when it was shown, why the card", async () => {
    const userId = await insertUser(pool);
    const shownAt = "2026-12-08T10:00:00.000Z";
    const typed = await request(appWith().app).post("/api/attempts").set("x-test-user", userId)
      .send({ cardId: "es:vocab:casa:noun", answer: "la casa", latencyMs: 2140.6, hintUsed: true, shownAt, why: "probe" }).expect(202);
    expect(await getAttempt(pool, typed.body.attemptId)).toMatchObject({
      outcome: "answered", latencyMs: 2141, hintUsed: true, shownAt: new Date(shownAt), corpusVersion: corpora.es.manifest.version,
      card: { why: "probe" },
    });
    const spoken = await request(appWith().app)
      .post(`/api/attempts?cardId=es:vocab:casa:noun&latencyMs=900&hintUsed=false&why=review`)
      .set("x-test-user", userId).set("content-type", "audio/webm").send(Buffer.from("opus")).expect(202);
    expect(await getAttempt(pool, spoken.body.attemptId)).toMatchObject({ source: "spoken", latencyMs: 900, hintUsed: false, card: { why: "review" } });
  });

  it("takes \"I don't know\" with no answer and still starts grading (which records the miss)", async () => {
    const userId = await insertUser(pool);
    const { app, calls } = appWith();
    const res = await request(app).post("/api/attempts").set("x-test-user", userId)
      .send({ cardId: "es:vocab:casa:noun", outcome: "dont_know", source: "spoken", latencyMs: 3000 }).expect(202);
    expect(await getAttempt(pool, res.body.attemptId)).toMatchObject({ outcome: "dont_know", source: "spoken", typedAnswer: null, audioBytes: 0, latencyMs: 3000 });
    expect(calls.at(-1)).toMatchObject({ name: "gradeAnswer", args: [res.body.attemptId] });
    await request(app).post("/api/attempts").set("x-test-user", userId).send({ cardId: "es:vocab:casa:noun", outcome: "maybe" }).expect(400);
    await request(app).post("/api/attempts").set("x-test-user", userId).send({ cardId: "es:vocab:casa:noun", answer: "x", latencyMs: -4 }).expect(400);
  });

  it("records \"Got it\" on a correction once, after the grade, and only for your own attempt", async () => {
    const userId = await insertUser(pool);
    const other = await insertUser(pool);
    const { app } = appWith();
    const { body } = await request(app).post("/api/attempts").set("x-test-user", userId).send({ cardId: "es:vocab:casa:noun", answer: "perro" }).expect(202);
    await markGraded(pool, body.attemptId, { correct: false, feedback: "Different word.", grader: "fake@1" });
    await request(app).post(`/api/attempts/${body.attemptId}/seen`).set("x-test-user", other).expect(200, { recorded: false });
    await request(app).post(`/api/attempts/${body.attemptId}/seen`).set("x-test-user", userId).expect(201, { recorded: true });
    await request(app).post(`/api/attempts/${body.attemptId}/seen`).set("x-test-user", userId).expect(200, { recorded: false });
    await request(app).post("/api/attempts/nope/seen").set("x-test-user", userId).expect(404);
    const { rows } = await pool.query("SELECT kind FROM attempt_events WHERE attempt_id = $1 ORDER BY id", [body.attemptId]);
    expect(rows.map((r) => r.kind)).toEqual(["run_started", "graded", "correction_seen"]);
    expect(await getAttempt(pool, body.attemptId)).toMatchObject({ status: "graded", correct: false });
  });

  it("refuses unknown cards, empty clips and anonymous callers", async () => {
    const userId = await insertUser(pool);
    const { app } = appWith();
    await request(app).post("/api/attempts").send({ cardId: "es:placement:01", answer: "x" }).expect(401);
    await request(app).post("/api/attempts").set("x-test-user", userId).send({ cardId: "nope", answer: "x" }).expect(400);
    await request(app).post("/api/attempts?cardId=es:placement:01").set("x-test-user", userId).set("content-type", "audio/webm").send(Buffer.alloc(0)).expect(400);
  });

  it("marks the attempt failed and answers 503 when workflows can't be reached", async () => {
    const userId = await insertUser(pool);
    const app = createApp({
      pool, getUser: headerAuth, startTask: recordingStartTask().startTask,
      startFlow: (async () => { throw new WorkflowsUnreachableError(new TypeError("fetch failed")); }) as never,
    });
    await request(app).post("/api/attempts").set("x-test-user", userId).send({ cardId: "es:placement:01", answer: "x" }).expect(503);
    const list = await request(app).get("/api/attempts").set("x-test-user", userId).expect(200);
    expect(list.body.counts).toEqual({ pending: 0, graded: 0, failed: 1 });
  });
});

describe("GET /api/placement/result", () => {
  it("estimates the level from graded placement answers and says when grading is done", async () => {
    const userId = await insertUser(pool);
    const { app } = appWith();
    const ids: Record<string, string> = {};
    for (const cardId of ["es:placement:01", "es:placement:10", "es:placement:12"]) { // A1 word, A2 phrase, B1 phrase
      ids[cardId] = (await request(app).post("/api/attempts").set("x-test-user", userId).send({ cardId, answer: "?" })).body.attemptId;
    }
    let res = await request(app).get("/api/placement/result").set("x-test-user", userId).expect(200);
    expect(res.body).toMatchObject({ level: null, done: false, counts: { pending: 3 } });

    // Grade by hand: A1 and A2 all right, B1 all wrong.
    for (const [cardId, attemptId] of Object.entries(ids)) {
      const s = getPlacementSentence(cardId)!;
      await appendFacts(pool, s.items.map((i) => factInput({ userId, attemptId, itemId: i.itemId, skill: i.skill, correct: s.level !== "B1" })));
      await markGraded(pool, attemptId, { correct: s.level !== "B1", feedback: "ok" });
    }
    res = await request(app).get("/api/placement/result").set("x-test-user", userId).expect(200);
    expect(res.body).toMatchObject({ level: "A2", done: true });
    expect(res.body.byLevel.map((r: { level: string; share: number }) => [r.level, r.share])).toEqual([["A1", 1], ["A2", 1], ["B1", 0]]);
  });
});

describe("placementLevel", () => {
  it("climbs while levels pass, counts skipped lower levels as reached, and floors at A1", () => {
    expect(placementLevel([])).toEqual({ level: null, byLevel: [] });
    expect(placementLevel([{ level: "B1", correct: 8, total: 10 }, { level: "B2", correct: 5, total: 10 }]).level).toBe("B1");
    expect(placementLevel([{ level: "B1", correct: 2, total: 10 }]).level).toBe("A2");
    expect(placementLevel([{ level: "A1", correct: 1, total: 10 }]).level).toBe("A1");
    expect(placementLevel([{ level: "A1", correct: 9, total: 10 }, { level: "B1", correct: 9, total: 10 }]).level).toBe("A1");
  });
});

describe("POST /api/attempts/regrade", () => {
  it("grades the caller's failed answers again from what they saved, with a fresh idempotency key", async () => {
    const userId = await insertUser(pool);
    const other = await insertUser(pool);
    const { app, calls } = appWith();
    const send = (u: string) => request(app).post("/api/attempts?cardId=es:placement:05").set("x-test-user", u).set("content-type", "audio/webm").send(Buffer.from("clip"));
    const mine = (await send(userId).expect(202)).body.attemptId;
    const theirs = (await send(other).expect(202)).body.attemptId;
    await markFailed(pool, mine, "Gemini: HTTP 404");
    await markFailed(pool, theirs, "Gemini: HTTP 404");

    const res = await request(app).post("/api/attempts/regrade").set("x-test-user", userId).expect(202);
    expect(res.body).toEqual({ started: 1 });
    expect(calls.at(-1)).toMatchObject({ name: "gradeAnswer", args: [mine], idempotencyKey: `${mine}:again1` });
    expect((await getAttempt(pool, mine))!.status).toBe("pending");
    expect((await getAttempt(pool, theirs))!.status).toBe("failed");

    await request(app).post("/api/attempts/regrade").set("x-test-user", userId).expect(202, { started: 0 });
  });
});
