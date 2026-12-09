// Practice rounds: settings -> card specs -> word cards now, the rest from generateCards.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import type pg from "pg";
import { createPool, getAttempt, getRound, listCards } from "@dimelo/db";
import { isRegular, TENSE_OF } from "@dimelo/corpus";
import { createTestDatabase, insertUser, type TestDatabase } from "@dimelo/testkit";
import { createApp } from "../src/app.js";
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

const appWith = (opts: { roundWaitMs?: number; startTask?: unknown } = {}) => {
  const fake = recordingStartTask();
  const app = createApp({ pool, getUser: headerAuth, startTask: (opts.startTask ?? fake.startTask) as never, startFlow: fake.startFlow, roundWaitMs: opts.roundWaitMs });
  return { app, calls: fake.calls };
};

describe("POST /api/rounds", () => {
  it("plans a round, returns its word cards at once and starts generateCards for the rest", async () => {
    const userId = await insertUser(pool);
    const { app, calls } = appWith();
    const res = await request(app).post("/api/rounds").set("x-test-user", userId).send({}).expect(201);
    expect(res.body.total).toBe(20);
    expect(res.body.cards.length).toBeGreaterThan(10); // a new learner: mostly single-word probes
    expect(res.body.cards[0]).toMatchObject({ id: expect.any(String), direction: "en-es", length: "word", writer: "word@1", prompt: expect.any(String), answer: expect.any(String) });
    expect(calls).toEqual([{ name: "generateCards", args: [{ roundId: res.body.roundId }] }]); // the two grammar sentences
    expect(res.body.done).toBe(false);
  });

  it("asks Spanish -> English when told to", async () => {
    const userId = await insertUser(pool);
    const res = await request(appWith().app).post("/api/rounds").set("x-test-user", userId).send({ direction: "es-en" }).expect(201);
    const casa = res.body.cards.find((c: { direction: string }) => c.direction === "es-en");
    expect(res.body.cards.every((c: { direction: string }) => c.direction === "es-en")).toBe(true);
    expect(casa.prompt).not.toBe(casa.answer);
  });

  it("fills in word cards when the writer can't start, or hasn't finished in time", async () => {
    const userId = await insertUser(pool);
    const down = async () => { throw new WorkflowsUnreachableError("no workflows"); };
    const res = await request(appWith({ startTask: down }).app).post("/api/rounds").set("x-test-user", userId).send({}).expect(201);
    expect(res.body).toMatchObject({ done: true });
    expect(res.body.cards.filter((c: { writer: string }) => c.writer === "fallback@1")).toHaveLength(2);

    const slow = await request(appWith().app).post("/api/rounds").set("x-test-user", userId).send({}).expect(201);
    expect(slow.body.done).toBe(false);
    await request(appWith({ roundWaitMs: 60_000 }).app).get(`/api/rounds/${slow.body.roundId}`).set("x-test-user", userId).expect(200).expect((r) => expect(r.body.done).toBe(false));
    const late = await request(appWith({ roundWaitMs: 0 }).app).get(`/api/rounds/${slow.body.roundId}`).set("x-test-user", userId).expect(200);
    expect(late.body).toMatchObject({ done: true, total: 20 });
  });

  it("drills one tense, and refuses a drill that isn't on the list", async () => {
    const userId = await insertUser(pool);
    const { app } = appWith();
    const drills = await request(app).get("/api/drills").set("x-test-user", userId).expect(200);
    expect(drills.body.find((d: { id: string }) => d.id === "es:gram:preterite-regular")).toMatchObject({ title: expect.any(String), level: "A2" });
    expect(drills.body.find((d: { id: string }) => d.id === "es:gram:adjective-agreement")).toBeUndefined();
    const res = await request(app).post("/api/rounds").set("x-test-user", userId).send({ focus: "drill", drill: "es:gram:preterite-regular", size: 5 }).expect(201);
    expect(res.body).toMatchObject({ total: 5, cards: [] }); // all phrases: all from the writer
    // With the keyless writer, only regular verbs and the tenses it can conjugate are offered.
    expect(drills.body.every((d: { id: string }) => d.id in TENSE_OF)).toBe(true);
    const specs = (await getRound(pool, res.body.roundId))!.specs;
    expect(specs.every((s) => isRegular(s.targets[0].split(":")[2]))).toBe(true);
    await request(app).post("/api/rounds").set("x-test-user", userId).send({ focus: "drill", drill: "es:gram:adjective-agreement" }).expect(400);
    await request(app).post("/api/rounds").set("x-test-user", userId).send({ direction: "sideways" }).expect(400);
  });

  it("doesn't ask again what you just answered, even while it's still being graded", async () => {
    const userId = await insertUser(pool);
    const { app } = appWith();
    const first = await request(app).post("/api/rounds").set("x-test-user", userId).send({}).expect(201);
    for (const card of first.body.cards) await request(app).post("/api/attempts").set("x-test-user", userId).send({ cardId: card.id, answer: "x" }).expect(202);
    const second = await request(app).post("/api/rounds").set("x-test-user", userId).send({}).expect(201);
    const asked = new Set(first.body.cards.map((c: { prompt: string }) => c.prompt));
    expect(second.body.cards.filter((c: { prompt: string }) => asked.has(c.prompt))).toEqual([]);
  });

  it("an answer to a written card is graded against the stored card; other people's cards are refused", async () => {
    const userId = await insertUser(pool);
    const other = await insertUser(pool);
    const { app, calls } = appWith();
    const round = await request(app).post("/api/rounds").set("x-test-user", userId).send({ direction: "es-en" }).expect(201);
    const card = round.body.cards[0];
    const res = await request(app).post("/api/attempts").set("x-test-user", userId).send({ cardId: card.id, answer: "something" }).expect(202);
    const a = await getAttempt(pool, res.body.attemptId);
    expect(a).toMatchObject({ kind: "practice", cardId: card.id, card: { direction: "es-en", prompt: card.prompt, writer: "word@1", items: [{ skill: "recognize" }] } });
    expect(calls.at(-1)).toMatchObject({ name: "gradeAnswer" });
    await request(app).post("/api/attempts").set("x-test-user", other).send({ cardId: card.id, answer: "x" }).expect(400);
    await request(app).get(`/api/rounds/${round.body.roundId}`).set("x-test-user", other).expect(404);
    expect(await listCards(pool, round.body.roundId)).toHaveLength(round.body.cards.length);
  });
});
