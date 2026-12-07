/**
 * Zero-token guard. Add to `setupFiles` in each app's vitest config.
 *
 * - Forces the fake AI provider and blanks real provider keys, so a key in
 *   your shell or .env can never be spent by a test.
 * - Replaces global fetch with one that only allows localhost, so any code
 *   path that tries to reach OpenAI, Anthropic, Render's API, etc. fails loudly
 *   instead of costing money.
 */
import { beforeAll, afterAll } from "vitest";

process.env.AI_PROVIDER = "fake";
process.env.NODE_ENV = "test";
for (const key of ["OPENAI_API_KEY", "ANTHROPIC_API_KEY", "DEEPGRAM_API_KEY", "RENDER_API_KEY"]) {
  delete process.env[key];
}

const LOCAL = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
const realFetch = globalThis.fetch;

beforeAll(() => {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
    if (!LOCAL.has(url.hostname)) {
      throw new Error(
        `Blocked network call to ${url.origin} during tests. Use the fake provider or mock this call.`,
      );
    }
    return realFetch(input, init);
  }) as typeof fetch;
});

afterAll(() => {
  globalThis.fetch = realFetch;
});
