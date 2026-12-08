// Progress routes. listFacts and placementTallies are the only database calls, so a fake
// pool that returns canned rows is enough: no Postgres needed here.
import { describe, it, expect } from "vitest";
import request from "supertest";
import type pg from "pg";
import { corpora, placementPlan } from "@dimelo/corpus";
import { createApp } from "../src/app.js";
import { headerAuth, pick, recordingStartTask } from "./helpers.js";

const es = corpora.es;
const top = [...es.vocab].sort((a, b) => a.rank - b.rank);

function appWithFacts(rows: { item_id: string; correct: boolean }[], tallies: { level: string; correct: number; total: number }[] = []) {
  const pool = {
    query: async (sql: string) => sql.includes("a.kind = 'placement'") ? { rows: tallies } : ({
      rows: rows.map((r, i) => ({ id: String(i + 1), user_id: "u1", item_id: r.item_id, correct: r.correct, created_at: new Date(i * 1000) })),
    }),
  } as unknown as pg.Pool;
  return createApp({ pool, getUser: headerAuth, ...pick(recordingStartTask()) });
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
    // Every tested word is read from its answers: 30 right (known), 10 missed.
    const v = res.body.vocab;
    expect(v.estimate.testedKnown + v.estimate.testedMissed).toBe(40);
    expect(v.estimate.testedMissed).toBe(10);
    expect(v.posterior).toHaveLength(es.vocab.length);
    expect(v.posterior[0]).toMatch(/[0-4]/); // missed
    expect(v.posterior[1]).toMatch(/[5-9]/); // right
    expect(v.posterior[40]).toBe(".");       // untested
    expect(v.observed.reduce((s: number, b: { tested: number }) => s + b.tested, 0)).toBe(40);
    expect(v.observed[0]).toMatchObject({ from: 1, to: 100, tested: 40, known: 30, missed: 10 });
    for (const pt of v.curve) expect(pt.lo <= pt.p && pt.p <= pt.hi).toBe(true);
    expect(res.body.grammar.levels).toHaveLength(es.grammar.length);
  });

  // The bug this guards: a B1 learner's first placement sentences, all right, read as C1
  // (~6,450 words), because a few common words extrapolated up the whole curve.
  it("anchors a short placement to the placement level, with a wide range", async () => {
    // The first steps graded so far: A1 to B1 words and phrases, all right.
    const sentences = placementPlan().filter((s) => s.stage !== "sentence" && ["A1", "A2", "B1"].includes(s.level));
    const rows = sentences.flatMap((s) => s.items.map((it) => ({ item_id: it.itemId, correct: true })));
    const tallies = ["A1", "A2", "B1"].map((level) => {
      const n = sentences.filter((s) => s.level === level).reduce((k, s) => k + s.items.length, 0);
      return { level, correct: n, total: n };
    });
    const res = await request(appWithFacts(rows, tallies)).get("/api/progress").set("x-test-user", "u1").expect(200);
    const e = res.body.vocab.estimate;
    expect(res.body.vocab.tested).toBeLessThan(40);
    expect(e.levelHint).toBe("B1");
    expect(e.known).toBeGreaterThan(1500);
    expect(e.known).toBeLessThan(4000);
    expect(e.high - e.low).toBeGreaterThan(1500);
    expect(["B1", "B2"]).toContain(res.body.vocab.level);
  });

  it("serves the same demo learner to anyone with ?demo, without touching the ledger", async () => {
    const a = await request(appWithFacts([])).get("/api/progress?demo=1").expect(200);
    const b = await request(appWithFacts([])).get("/api/progress?demo").expect(200);
    expect(a.body.demo).toBe(true);
    expect(a.body.vocab.tested).toBeGreaterThan(300);
    expect(a.body).toEqual(b.body);
  });
});
