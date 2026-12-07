/**
 * Vitest globalSetup for any app that needs the real Dímelo schema.
 * Point `test.globalSetup` at "@dimelo/testkit/global-setup".
 * Runs packages/db migrations and the vocab seed once into the template database.
 */
import { migrate, seed } from "@dimelo/db";
import { startTestPostgres } from "./postgres.js";

export default () =>
  startTestPostgres(async (url) => {
    await migrate(url);
    await seed(url);
  });
