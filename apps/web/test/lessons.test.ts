// The lesson API: start buildLesson with the lesson id, and never leave a lesson
// "writing" forever when its run didn't start, failed, or got stuck.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import type pg from "pg";
import { createLesson, createPool } from "@dimelo/db";
import { createTestDatabase, insertUser, type TestDatabase } from "@dimelo/testkit";
import { createApp } from "../src/app.js";
import { headerAuth, recordingStartTask } from "./helpers.js";

let tdb: TestDatabase;
let pool: pg.Pool;
beforeAll(async () => { tdb = await createTestDatabase(); pool = createPool(tdb.url); });
afterAll(async () => { await pool.end(); await tdb.drop(); });

describe("lessons", () => {
  it("starts buildLesson with only the lesson id and remembers the run", async () => {
    const fake = recordingStartTask();
    const app = createApp({ pool, getUser: headerAuth, ...fake });
    const userId = await insertUser(pool);
    const { body } = await request(app).post("/api/lessons").set("x-test-user", userId).expect(202);
    expect(body).toMatchObject({ status: "writing", runId: expect.stringMatching(/^frn-fake-/) });
    expect(fake.calls).toEqual([{ name: "buildLesson", args: [body.id], idempotencyKey: body.id }]);
  });

  it("records why a run didn't start, so the page shows it instead of waiting", async () => {
    const startFlow = async () => { throw Object.assign(new Error("Forbidden: this key can't run workflows"), { status: 403 }); };
    const app = createApp({ pool, getUser: headerAuth, startTask: recordingStartTask().startTask, startFlow: startFlow as never });
    const userId = await insertUser(pool);
    await request(app).post("/api/lessons").set("x-test-user", userId).expect(500);
    const { body } = await request(app).get("/api/lessons/latest").set("x-test-user", userId).expect(200);
    expect(body).toMatchObject({ status: "failed", error: expect.stringMatching(/didn't start: Forbidden/) });
  });

  it("asks Render about a run that's still writing, and records a failed one", async () => {
    const userId = await insertUser(pool);
    const lesson = await createLesson(pool, userId);
    // lessons are append-only, so move the clock forward instead of backdating the row
    const { setLessonRun } = await import("@dimelo/db");
    await setLessonRun(pool, lesson.id, "frn-boom");
    const app = createApp({ pool, getUser: headerAuth, ...recordingStartTask(), getFlowRun: async () => ({ status: "failed", error: "task buildLesson not found" }) });
    const realNow = Date.now;
    Date.now = () => realNow() + 10_000;
    try {
      const { body } = await request(app).get(`/api/lessons/${lesson.id}`).set("x-test-user", userId).expect(200);
      expect(body).toMatchObject({ status: "failed", error: "The workflow run frn-boom failed: task buildLesson not found" });
    } finally {
      Date.now = realNow;
    }
  });
});
