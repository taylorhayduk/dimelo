/**
 * Vitest globalSetup for any app that needs the real Dímelo schema.
 * Point `test.globalSetup` at "@dimelo/testkit/global-setup".
 * Runs packages/db migrations once into the template database. (The corpus is JSON, not seeded.)
 */
import { migrate } from "@dimelo/db";
import { startTestPostgres } from "./postgres.js";

export default () =>
  startTestPostgres(async (url) => {
    await migrate(url);
  });
