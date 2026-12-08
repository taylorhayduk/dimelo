// Progress routes. listFacts is the only database call, so a fake pool that returns
// canned rows is enough: no Postgres needed here.
import { describe, it, expect } from "vitest";
import request from "supertest";
import type pg from "pg";
import { corpora } from "@dimelo/corpus";
import { createApp } from "../src/app.js";
import { headerAuth, recordingStartTask } from "./helpers.js";

const es = corpora.es;
const top = [...es.vocab].sort((a, b) => a.rank - b.rank);

function appWithFacts(rows: { item_id: string; correct: boolean }[]) {
  const pool = {
    query: async () => ({
      rows: rows.map((r, i) => ({ id: String(i + 1), user_id: "u1", item_id: r.item_id, correct: r.correct, created_at: new Date(i * 1000) })),
    }),
  } as unknown as pg.Pool;
  return createApp({ pool, getUser: headerAuth, startTask: recordingStartTask().startTask });
}

describe("GET /api/corpus/map", () => {
  it("lists every word by rank and every grammar point with its grammar prerequisites", async () => {
    const res = await request(appWithFacts([])).get("/api/corpus/map").expect(200);
    expect(res.headers["cache-control"]).toContain("max-age");
    expect(res.body.vocab).toHaveLength(es.vocab.length);
    expect(res.body.vocab[0]).toEqual([top[0].lemma, top[0].pos, top[0].en[0]]);
    expect(res.body.grammar).toHaveLength(es.grammar.length);
    expect(res.body.levels).toEqual(["A1", "A2", "B1", "B2", "C1"]);
    for (const g of res.body.grammar) for (const p of g.prerequisites) expect(p).toMatch(/^es:gram:/);
  });
});

describe("GET /api/progress", () => {
  it("needs a signed-in user", async () => {
    await request(appWithFacts([])).get("/api/progress").expect(401);
  });

  it("folds the user's facts into levels and an estimate", async () => {
    const rows = top.slice(0, 40).map((w, i) => ({ item_id: w.id, correct: i % 4 !== 0 }));
    const res = await request(appWithFacts(rows)).get("/api/progress").set("x-test-user", "u1").expect(200);
    expect(res.body.demo).toBe(false);
    expect(res.body.vocab.levels).toHaveLength(es.vocab.length);
    expect(res.body.vocab.levels.slice(0, 4)).toBe("1444");
    expect(res.body.vocab.tested).toBe(40);
    expect(res.body.vocab.estimate.known).toBeGreaterThan(30);
    expect(res.body.grammar.levels).toHaveLength(es.grammar.length);
  });

  it("serves the same demo learner to anyone with ?demo, without touching the ledger", async () => {
    const a = await request(appWithFacts([])).get("/api/progress?demo=1").expect(200);
    const b = await request(appWithFacts([])).get("/api/progress?demo").expect(200);
    expect(a.body.demo).toBe(true);
    expect(a.body.vocab.tested).toBeGreaterThan(300);
    expect(a.body).toEqual(b.body);
  });
});
