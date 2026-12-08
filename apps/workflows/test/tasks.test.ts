// The registered tasks, run in-process with a fake TaskContext: the same code
// path Render runs, minus the task server. Nothing talks to Render or to
// `render workflows dev`.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import pg from "pg";
import { anyVocabItemId, createTestDatabase, fakeTaskContext, insertUser, type TestDatabase } from "@dimelo/testkit";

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
    expect(tasks.recordVocabFact.name).toBe("recordVocabFact");
  });

  it("dbPing returns its run id and reaches Postgres", async () => {
    const { ctx } = fakeTaskContext({ taskRunId: "trn-ping" });
    const res = await tasks.dbPing.func(ctx);
    expect(res).toMatchObject({ taskRunId: "trn-ping", dbHost: "localhost" });
    expect(res.vocabItems).toBeGreaterThan(0);
  });

  it("recordVocabFact writes the fact through the task wrapper", async () => {
    const client = new pg.Client({ connectionString: tdb.url });
    await client.connect();
    const userId = await insertUser(client);
    const vocabItemId = await anyVocabItemId(client);

    const { ctx } = fakeTaskContext({ taskRunId: "trn-fact" });
    const res = await tasks.recordVocabFact.func(ctx, { userId, vocabItemId, correct: false, source: "typed" });

    expect(res.taskRunId).toBe("trn-fact");
    if (!res.recorded) throw new Error(res.reason);
    const { rows } = await client.query("SELECT correct FROM vocab_facts WHERE id = $1", [res.factId]);
    expect(rows).toEqual([{ correct: false }]);
    await client.end();
  });
});
