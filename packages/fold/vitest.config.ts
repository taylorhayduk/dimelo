import { defineProject } from "vitest/config";

// Pure functions: no database, no network.
export default defineProject({
  test: { name: "fold" },
});
