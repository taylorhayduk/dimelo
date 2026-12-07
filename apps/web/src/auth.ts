import { betterAuth } from "better-auth";
import type pg from "pg";

/**
 * Auth: Better Auth, self-hosted in our own Postgres. No third-party account,
 * no API keys, so a fresh fork deploys with auth working. Email + password only.
 * Tables are created by packages/db/migrations/001_auth.sql.
 */
export function createAuth(pool: pg.Pool) {
  return betterAuth({
    database: pool,
    secret: process.env.BETTER_AUTH_SECRET,
    // On Render, RENDER_EXTERNAL_URL is set automatically for web services.
    baseURL: process.env.BETTER_AUTH_URL ?? process.env.RENDER_EXTERNAL_URL ?? "http://localhost:3000",
    emailAndPassword: { enabled: true, autoSignIn: true },
  });
}

export type Auth = ReturnType<typeof createAuth>;
