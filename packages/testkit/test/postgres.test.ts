import { describe, it, expect, afterAll } from "vitest";
import pg from "pg";
import { createTestDatabase } from "../src/postgres.js";

describe("createTestDatabase", async () => {
  const a = await createTestDatabase();
  const b = await createTestDatabase();
  const ca = new pg.Client({ connectionString: a.url });
  const cb = new pg.Client({ connectionString: b.url });
  await ca.connect();
  await cb.connect();
  afterAll(async () => {
    await ca.end();
    await cb.end();
    await a.drop();
    await b.drop();
  });

  it("clones the migrated, seeded template", async () => {
    const { rows } = await ca.query("SELECT count(*)::int AS n FROM vocab_items");
    expect(rows[0].n).toBeGreaterThan(0);
  });

  it("keeps each database private", async () => {
    await ca.query(`INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
                    VALUES ('u1', 'A', 'a@example.com', false, now(), now())`);
    const { rows } = await cb.query(`SELECT count(*)::int AS n FROM "user"`);
    expect(rows[0].n).toBe(0);
  });
});
