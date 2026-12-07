/**
 * Throwaway Postgres for integration tests.
 *
 * One server per test run, one fresh database per test file:
 *
 *   1. `startTestPostgres()` (Vitest globalSetup) uses TEST_DATABASE_URL if set,
 *      otherwise starts a disposable postgres:16 container with Testcontainers.
 *   2. It runs your migrations once into a template database.
 *   3. `createTestDatabase()` (per test file) clones the template with
 *      `CREATE DATABASE … TEMPLATE …`, which takes milliseconds, so every file
 *      starts from an identical, migrated, empty schema and can't see another
 *      file's rows.
 */
import pg from "pg";
import { randomBytes } from "node:crypto";

export const TEMPLATE_DB = "dimelo_test_template";

/** Env vars that globalSetup hands to test workers. */
export const ENV_ADMIN_URL = "DIMELO_TEST_ADMIN_URL";

export type Migrate = (databaseUrl: string) => Promise<unknown>;

function withDatabase(url: string, database: string): string {
  const u = new URL(url);
  u.pathname = `/${database}`;
  return u.toString();
}

async function admin<T>(adminUrl: string, fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

/** Ident-quote a database name we generated ourselves. */
function ident(name: string): string {
  if (!/^[a-z0-9_]+$/.test(name)) throw new Error(`unsafe database name: ${name}`);
  return `"${name}"`;
}

/**
 * Start (or reuse) a Postgres server and build the migrated template.
 * Returns a teardown function, which is what Vitest globalSetup expects.
 */
export async function startTestPostgres(migrate: Migrate): Promise<() => Promise<void>> {
  // Running several Vitest projects at once: the first project's setup starts
  // the server and builds the template, and the rest reuse it.
  if (process.env[ENV_ADMIN_URL]) return async () => {};

  let adminUrl = process.env.TEST_DATABASE_URL;
  let stop: (() => Promise<unknown>) | undefined;

  if (!adminUrl) {
    // Imported lazily so TEST_DATABASE_URL users never need Docker installed.
    const { PostgreSqlContainer } = await import("@testcontainers/postgresql");
    const container = await new PostgreSqlContainer("postgres:16-alpine").start();
    adminUrl = withDatabase(container.getConnectionUri(), "postgres");
    stop = () => container.stop();
  }

  await admin(adminUrl, async (c) => {
    await c.query(`DROP DATABASE IF EXISTS ${ident(TEMPLATE_DB)} WITH (FORCE)`);
    await c.query(`CREATE DATABASE ${ident(TEMPLATE_DB)}`);
  });
  await migrate(withDatabase(adminUrl, TEMPLATE_DB));

  process.env[ENV_ADMIN_URL] = adminUrl;

  return async () => {
    await stop?.();
  };
}

export interface TestDatabase {
  /** Connection string for this file's private database. */
  url: string;
  /** Drop the database. Call it in afterAll. */
  drop: () => Promise<void>;
}

/** Clone the migrated template into a database only this test file uses. */
export async function createTestDatabase(): Promise<TestDatabase> {
  const adminUrl = process.env[ENV_ADMIN_URL];
  if (!adminUrl) {
    throw new Error(
      `${ENV_ADMIN_URL} is not set. Add the testkit globalSetup to this app's vitest config.`,
    );
  }
  const name = `dimelo_test_${randomBytes(6).toString("hex")}`;
  await admin(adminUrl, (c) =>
    c.query(`CREATE DATABASE ${ident(name)} TEMPLATE ${ident(TEMPLATE_DB)}`),
  );
  return {
    url: withDatabase(adminUrl, name),
    drop: () =>
      admin(adminUrl, async (c) => {
        await c.query(`DROP DATABASE IF EXISTS ${ident(name)} WITH (FORCE)`);
      }),
  };
}
