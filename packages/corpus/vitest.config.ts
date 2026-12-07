import { defineProject } from "vitest/config";

// Pure functions over committed data: no database, so no Postgres global setup.
export default defineProject({
  test: {
    name: "corpus",
    setupFiles: ["@dimelo/testkit/no-network"],
  },
});
