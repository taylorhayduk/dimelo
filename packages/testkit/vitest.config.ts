import { defineProject } from "vitest/config";

export default defineProject({
  test: {
    name: "testkit",
    globalSetup: ["./src/global-setup.ts"],
    setupFiles: ["./src/no-network.ts"],
  },
});
