import { defineConfig } from "vitest/config";

// One Vitest run over every app. Each project keeps its own config, so
// `npm run test:web` (or `npm test -w @dimelo/web`) runs that app alone.
export default defineConfig({
  test: {
    projects: ["apps/web", "apps/workflows", "packages/corpus", "packages/db", "packages/fold", "packages/testkit"],
  },
});
