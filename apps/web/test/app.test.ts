// HTTP routes against a throwaway database, with auth and Workflows faked.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import type pg from "pg";
import { appendFacts, createPool } from "@dimelo/db";
import { anyVocabItemId, createTestDatabase, factInput, insertUser, type TestDatabase } from "@dimelo/testkit";
import { corpusVersion } from "@dimelo/corpus";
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
  itemId = await anyVocabItemId();
});
afterAll(async () => {
  await pool.end();
  await tdb.drop();
});

const appWith = (fake = recordingStartTask()) => ({
  ...fake,
  app: createApp({ pool, getUser: headerAuth, startTask: fake.startTask, startFlow: fake.startFlow }),
});

describe("public routes", () => {
  it("GET /healthz checks the database", async () => {
    await request(appWith().app).get("/healthz").expect(200, { ok: true });
  });

  it("serves public pages with or without .html", async () => {
    for (const path of ["/progress", "/progress.html", "/architecture", "/architecture.html"]) {
      await request(appWith().app).get(path).expect(200).expect("Content-Type", /html/);
    }
  });

  it("GET /api/vocab serves the in-code corpus by priority", async () => {
    const res = await request(appWith().app).get("/api/vocab").expect(200);
    expect(res.body).toMatchObject({ corpus: "es", version: corpusVersion });
    expect(res.body).toMatchObject({ limit: 100, offset: 0 });
    expect(res.body.items).toHaveLength(100);
    expect(res.body.total).toBeGreaterThan(100);
    const priorities = res.body.items.map((r: { priority: number }) => r.priority);
    expect(priorities).toEqual([...priorities].sort((a, b) => b - a));
  });

  it("GET /api/vocab pages and filters by level", async () => {
    const app = appWith().app;
    const page1 = await request(app).get("/api/vocab?level=A1&limit=5").expect(200);
    const page2 = await request(app).get("/api/vocab?level=A1&limit=5&offset=5").expect(200);
    expect(page1.body.items).toHaveLength(5);
    expect([...page1.body.items, ...page2.body.items].every((i: { level: string }) => i.level === "A1")).toBe(true);
    expect(page2.body.items[0].id).not.toBe(page1.body.items[0].id);
    expect(page1.body.total).toBe(page2.body.total);
    await request(app).get("/api/vocab?level=Z9").expect(400);
  });
});

describe("signed-in routes", () => {
  it("refuse anonymous requests", async () => {
    const { app } = appWith();
    await request(app).get("/api/me").expect(401);
    await request(app).get("/api/facts").expect(401);
    await request(app).post("/api/facts").send({ itemId, correct: true }).expect(401);
    await request(app).post("/api/ledger/reset").expect(401);
  });

  it("GET /api/me returns the session user", async () => {
    const res = await request(appWith().app).get("/api/me").set("x-test-user", userId).expect(200);
    expect(res.body.id).toBe(userId);
  });

  it("POST /api/facts validates the body", async () => {
    const { app, calls } = appWith();
    await request(app).post("/api/facts").set("x-test-user", userId).send({ itemId }).expect(400);
    await request(app).post("/api/facts").set("x-test-user", userId).send({ correct: true }).expect(400);
    await request(app)
      .post("/api/facts")
      .set("x-test-user", userId)
      .send({ itemId: "es:vocab:nope:noun", correct: true })
      .expect(400, { error: 'Unknown item id: "es:vocab:nope:noun"' });
    const badSkill = await request(app)
      .post("/api/facts")
      .set("x-test-user", userId)
      .send({ itemId, skill: "telepathy", correct: true })
      .expect(400);
    expect(badSkill.body.error).toMatch(/Unknown skill "telepathy"/);
    expect(calls).toEqual([]);
  });

  it("POST /api/facts hands the fact to a workflow run and returns 202", async () => {
    const { app, calls } = appWith();
    const res = await request(app)
      .post("/api/facts")
      .set("x-test-user", userId)
      .send({ itemId, correct: true, answer: "la casa", prompt: "the house" })
      .expect(202);
    expect(res.body.taskRunId).toBe("trn-fake-1");
    expect(res.body.attemptId).toMatch(/^[0-9a-f-]{36}$/);
    expect(calls).toEqual([
      {
        name: "recordFacts",
        args: [[{
          userId, attemptId: res.body.attemptId, itemId, skill: "recall", correct: true, errorTags: [],
          corpusVersion, source: "typed", grader: "manual", answer: "la casa", prompt: "the house",
        }]],
      },
    ]);
  });

  it("GET /api/facts and POST /api/ledger/reset only touch the caller's facts", async () => {
    const other = await insertUser(pool);
    await appendFacts(pool, [factInput({ userId, itemId }), factInput({ userId: other, itemId, correct: false })]);
    const { app } = appWith();

    const mine = await request(app).get("/api/facts").set("x-test-user", userId).expect(200);
    expect(mine.body.every((f: { userId: string }) => f.userId === userId)).toBe(true);

    await request(app).post("/api/ledger/reset").set("x-test-user", userId).expect(200, { deleted: mine.body.length, attempts: 0, rounds: 0 });
    await request(app).get("/api/facts").set("x-test-user", userId).expect(200, []);
    const theirs = await request(app).get("/api/facts").set("x-test-user", other).expect(200);
    expect(theirs.body).toHaveLength(1);
  });
});

describe("workflows wiring", () => {
  it("GET /api/workflows/ping returns the run's status and results", async () => {
    const { app, calls } = appWith(recordingStartTask({ results: [{ facts: 3 }] }));
    const res = await request(app).get("/api/workflows/ping").expect(200);
    expect(res.body).toEqual({ taskRunId: "trn-fake-1", status: "completed", results: [{ facts: 3 }] });
    expect(calls[0]!.name).toBe("dbPing");
  });

  it("answers 503 with a hint when the workflow server is unreachable", async () => {
    const app = createApp({
      pool,
      getUser: headerAuth,
      startTask: (async () => {
        throw new WorkflowsUnreachableError(new TypeError("fetch failed"));
      }) as never,
      startFlow: recordingStartTask().startFlow,
    });
    const res = await request(app).get("/api/workflows/ping").expect(503);
    expect(res.body.error).toMatch(/workflow/i);
  });
});

describe("GET /api/deck", () => {
  it("needs a user, then serves a deck with prompts and reasons", async () => {
    const app = appWith().app;
    await request(app).get("/api/deck").expect(401);
    const res = await request(app).get("/api/deck?size=8").set("x-test-user", userId).expect(200);
    expect(res.body.cards).toHaveLength(8);
    for (const c of res.body.cards) {
      expect(c).toHaveProperty("prompt");
      expect(c).toHaveProperty("answer");
      expect(c.why.kind).toBe(c.kind);
    }
    const first = res.body.cards[0].itemId;
    const again = await request(app).get(`/api/deck?size=8&exclude=${encodeURIComponent(first)}`).set("x-test-user", userId).expect(200);
    expect(again.body.cards.map((c: { itemId: string }) => c.itemId)).not.toContain(first);
  });
});

