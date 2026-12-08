// Plain-SQL migrations: applies migrations/*.sql in name order, once each, in a transaction.
// Run as Render's preDeployCommand and locally with `npm run db:migrate`.
import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createPool } from "./index.js";
import { explainConnectionError } from "./diagnose.js";

const dir = fileURLToPath(new URL("../migrations/", import.meta.url));

export async function migrate(connectionString = process.env.DATABASE_URL): Promise<string[]> {
  const pool = createPool(connectionString);
  const applied: string[] = [];
  const client = await pool.connect();
  try {
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`);
    // One deploy at a time: a second migrator waits here instead of racing.
    await client.query("SELECT pg_advisory_lock(727274)");
    const done = new Set((await client.query("SELECT name FROM schema_migrations")).rows.map((r) => r.name));
    for (const name of (await readdir(dir)).filter((f) => f.endsWith(".sql")).sort()) {
      if (done.has(name)) continue;
      const sql = await readFile(dir + name, "utf8");
      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query("INSERT INTO schema_migrations (name) VALUES ($1)", [name]);
        await client.query("COMMIT");
        applied.push(name);
      } catch (err) {
        await client.query("ROLLBACK");
        throw new Error(`Migration ${name} failed: ${(err as Error).message}`);
      }
    }
  } finally {
    await client.query("SELECT pg_advisory_unlock(727274)").catch(() => {});
    client.release();
    await pool.end();
  }
  return applied;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  migrate().then((a) => console.log(a.length ? `Applied: ${a.join(", ")}` : "Schema up to date."))
    .catch((e) => { console.error(explainConnectionError(e) ?? e.message); process.exit(1); });
}
