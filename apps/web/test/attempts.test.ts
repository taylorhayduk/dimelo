// The front door, the placement script, and answers -> attempts -> gradeAnswer.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import type pg from "pg";
import { appendFacts, createPool, getAttempt, markGraded } from "@dimelo/db";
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

  it("serves the login, welcome and dev pages", async () => {
    for (const path of ["/login", "/welcome", "/dev"]) await request(appWith().app).get(path).expect(200).expect("Content-Type", /html/);
  });
});

describe("GET /api/placement", () => {
  it("describes every level and starts one level below the self-rating, without answers", async () => {
    const res = await request(appWith().app).get("/api/placement?level=B2").expect(200);
    expect(res.body.levels.map((l: { level: string }) => l.level)).toEqual(["A1", "A2", "B1", "B2", "C1", "C2"]);
    expect(res.body.sentences[0]).toEqual({ id: expect.any(String), level: "B1", en: expect.any(String) });
    expect(JSON.stringify(res.body)).not.toContain(corpora.es.placement!.sentences[0].es);
    await request(appWith().app).get("/api/placement?level=Z9").expect(400);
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
    for (const cardId of ["es:placement:01", "es:placement:05", "es:placement:10"]) {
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
