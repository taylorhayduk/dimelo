import { defineProject } from "vitest/config";

export default defineProject({
  test: {
    name: "workflows",
    globalSetup: ["@dimelo/testkit/global-setup"],
    setupFiles: ["@dimelo/testkit/no-network"],
  },
});
