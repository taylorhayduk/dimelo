// Real Better Auth against a throwaway database: sign up, get a session cookie,
// use it. Better Auth lives in our own Postgres, so this needs no account or key.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import type pg from "pg";
import { fromNodeHeaders, toNodeHandler } from "better-auth/node";
import { createPool } from "@dimelo/db";
import { createTestDatabase, type TestDatabase } from "@dimelo/testkit";
import { createApp } from "../src/app.js";
import { createAuth } from "../src/auth.js";
import { recordingStartTask } from "./helpers.js";

let tdb: TestDatabase;
let pool: pg.Pool;
let app: ReturnType<typeof createApp>;

beforeAll(async () => {
  process.env.BETTER_AUTH_SECRET = "test-secret-test-secret-test-secret-123";
  process.env.BETTER_AUTH_URL = "http://localhost:3000";
  tdb = await createTestDatabase();
  pool = createPool(tdb.url);
  const auth = createAuth(pool);
  app = createApp({
    pool,
    authHandler: toNodeHandler(auth),
    getUser: async (req) => (await auth.api.getSession({ headers: fromNodeHeaders(req.headers) }))?.user ?? null,
    startTask: recordingStartTask().startTask,
  });
});
afterAll(async () => {
  await pool.end();
  await tdb.drop();
});

describe("Better Auth email + password", () => {
  it("signs up, then uses the session cookie on a protected route", async () => {
    const signUp = await request(app)
      .post("/api/auth/sign-up/email")
      .set("origin", "http://localhost:3000")
      .send({ email: "ana@example.test", password: "correct-horse-battery", name: "Ana" })
      .expect(200);
    const cookie = signUp.headers["set-cookie"];
    expect(cookie).toBeDefined();

    const me = await request(app).get("/api/me").set("cookie", cookie!).expect(200);
    expect(me.body.email).toBe("ana@example.test");
  });

  it("rejects a wrong password", async () => {
    await request(app)
      .post("/api/auth/sign-in/email")
      .set("origin", "http://localhost:3000")
      .send({ email: "ana@example.test", password: "wrong-password-123" })
      .expect(401);
  });
});
