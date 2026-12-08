// HTTP routes against a throwaway database, with auth and Workflows faked.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import type pg from "pg";
import { appendVocabFact, createPool } from "@dimelo/db";
import { anyVocabItemId, createTestDatabase, insertUser, type TestDatabase } from "@dimelo/testkit";
import { createApp } from "../src/app.js";
import { WorkflowsUnreachableError } from "../src/workflows.js";
import { headerAuth, recordingStartTask } from "./helpers.js";

let tdb: TestDatabase;
let pool: pg.Pool;
let userId: string;
let itemId: string;

beforeAll(async () => {
  tdb = await createTestDatabase();
  pool = createPool(tdb.url);
  userId = await insertUser(pool);
  itemId = await anyVocabItemId(pool);
});
afterAll(async () => {
  await pool.end();
  await tdb.drop();
});

const appWith = (fake = recordingStartTask()) => ({
  ...fake,
  app: createApp({ pool, getUser: headerAuth, startTask: fake.startTask }),
});

describe("public routes", () => {
  it("GET /healthz checks the database", async () => {
    await request(appWith().app).get("/healthz").expect(200, { ok: true });
  });

  it("GET /api/vocab serves the in-code corpus by priority", async () => {
    const res = await request(appWith().app).get("/api/vocab").expect(200);
    expect(res.body.version).toBe(1);
    expect(res.body.items.length).toBeGreaterThan(0);
    const priorities = res.body.items.map((r: { priority: number }) => r.priority);
    expect(priorities).toEqual([...priorities].sort((a, b) => b - a));
  });
});

describe("signed-in routes", () => {
  it("refuse anonymous requests", async () => {
    const { app } = appWith();
    await request(app).get("/api/me").expect(401);
    await request(app).get("/api/facts").expect(401);
    await request(app).post("/api/facts").send({ vocabItemId: itemId, correct: true }).expect(401);
    await request(app).post("/api/ledger/reset").expect(401);
  });

  it("GET /api/me returns the session user", async () => {
    const res = await request(appWith().app).get("/api/me").set("x-test-user", userId).expect(200);
    expect(res.body.id).toBe(userId);
  });

  it("POST /api/facts validates the body", async () => {
    const { app, calls } = appWith();
    await request(app).post("/api/facts").set("x-test-user", userId).send({ vocabItemId: itemId }).expect(400);
    await request(app).post("/api/facts").set("x-test-user", userId).send({ correct: true }).expect(400);
    await request(app)
      .post("/api/facts")
      .set("x-test-user", userId)
      .send({ vocabItemId: "vocab:nope:noun", correct: true })
      .expect(400, { error: "Unknown vocab item id: vocab:nope:noun" });
    expect(calls).toEqual([]);
  });

  it("POST /api/facts hands the fact to a workflow run and returns 202", async () => {
    const { app, calls } = appWith();
    const res = await request(app)
      .post("/api/facts")
      .set("x-test-user", userId)
      .send({ vocabItemId: itemId, correct: true, answer: "la casa", prompt: "the house" })
      .expect(202);
    expect(res.body.taskRunId).toBe("trn-fake-1");
    expect(calls).toEqual([
      {
        name: "recordVocabFact",
        args: [{ userId, vocabItemId: itemId, correct: true, source: "typed", answer: "la casa", prompt: "the house" }],
      },
    ]);
  });

  it("GET /api/facts and POST /api/ledger/reset only touch the caller's facts", async () => {
    const other = await insertUser(pool);
    await appendVocabFact(pool, { userId, vocabItemId: itemId, correct: true, source: "typed" });
    await appendVocabFact(pool, { userId: other, vocabItemId: itemId, correct: false, source: "typed" });
    const { app } = appWith();

    const mine = await request(app).get("/api/facts").set("x-test-user", userId).expect(200);
    expect(mine.body.every((f: { userId: string }) => f.userId === userId)).toBe(true);

    await request(app).post("/api/ledger/reset").set("x-test-user", userId).expect(200, { deleted: mine.body.length });
    await request(app).get("/api/facts").set("x-test-user", userId).expect(200, []);
    const theirs = await request(app).get("/api/facts").set("x-test-user", other).expect(200);
    expect(theirs.body).toHaveLength(1);
  });
});

describe("workflows wiring", () => {
  it("GET /api/workflows/ping returns the run's status and results", async () => {
    const { app, calls } = appWith(recordingStartTask({ results: [{ vocabItems: 3 }] }));
    const res = await request(app).get("/api/workflows/ping").expect(200);
    expect(res.body).toEqual({ taskRunId: "trn-fake-1", status: "completed", results: [{ vocabItems: 3 }] });
    expect(calls[0]!.name).toBe("dbPing");
  });

  it("answers 503 with a hint when the workflow server is unreachable", async () => {
    const app = createApp({
      pool,
      getUser: headerAuth,
      startTask: (async () => {
        throw new WorkflowsUnreachableError(new TypeError("fetch failed"));
      }) as never,
    });
    const res = await request(app).get("/api/workflows/ping").expect(503);
    expect(res.body.error).toMatch(/workflow/i);
  });
});
