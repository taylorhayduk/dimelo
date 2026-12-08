// The registered tasks, run in-process with a fake TaskContext: the same code
// path Render runs, minus the task server. Nothing talks to Render or to
// `render workflows dev`.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import pg from "pg";
import { createTestDatabase, factInput, fakeTaskContext, insertUser, type TestDatabase } from "@dimelo/testkit";

let tdb: TestDatabase;
let tasks: typeof import("../src/tasks.js");

beforeAll(async () => {
  tdb = await createTestDatabase();
  // tasks.ts builds its pool lazily from DATABASE_URL, so set it before the first run.
  process.env.DATABASE_URL = tdb.url;
  tasks = await import("../src/tasks.js");
});
afterAll(async () => {
  await tasks.closeDb();
  await tdb.drop();
});

describe("registered tasks", () => {
  it("use the names the web service starts them by", () => {
    // apps/web calls startTask(`${WORKFLOW_SLUG}/<name>`): a rename here breaks it silently.
    expect(tasks.dbPing.name).toBe("dbPing");
    expect(tasks.recordFacts.name).toBe("recordFacts");
    expect(tasks.generateCards.name).toBe("generateCards");
  });

  it("dbPing returns its run id and reaches Postgres", async () => {
    const { ctx } = fakeTaskContext({ taskRunId: "trn-ping" });
    const res = await tasks.dbPing.func(ctx);
    expect(res).toMatchObject({ taskRunId: "trn-ping", dbHost: "localhost" });
    expect(res.corpora.es.vocabItems).toBeGreaterThan(0);
  });

  it("recordFacts writes the facts through the task wrapper", async () => {
    const client = new pg.Client({ connectionString: tdb.url });
    await client.connect();
    const userId = await insertUser(client);

    const { ctx } = fakeTaskContext({ taskRunId: "trn-fact" });
    const res = await tasks.recordFacts.func(ctx, [factInput({ userId, correct: false })]);

    expect(res.taskRunId).toBe("trn-fact");
    if (!res.recorded) throw new Error(res.reason);
    const { rows } = await client.query("SELECT correct FROM facts WHERE id = ANY($1)", [res.factIds]);
    expect(rows).toEqual([{ correct: false }]);
    await client.end();
  });
});
