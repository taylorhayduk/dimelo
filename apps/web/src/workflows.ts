import { Render } from "@renderinc/sdk";

// RENDER_USE_LOCAL_DEV=true points the SDK at `render workflows dev` (localhost:8120).
// In production it uses RENDER_API_KEY against api.render.com.
// Created on first use: `new Render()` throws without RENDER_API_KEY (unless in
// local dev mode), and importing this module shouldn't need a key.
let client: Render | undefined;
const render = () => (client ??= new Render());
const slug = process.env.WORKFLOW_SLUG ?? "dimelo-workflows";

/**
 * Start a task run and return its ID without waiting for the result.
 * Root-level run triggers are rate limited, and a 429 is rejected, not queued,
 * so retry with exponential backoff and jitter.
 */
export async function startTask(name: string, args: unknown[], attempts = 5) {
  for (let i = 0; ; i++) {
    try {
      return await render().workflows.startTask(`${slug}/${name}`, args);
    } catch (err) {
      const status = (err as { status?: number; statusCode?: number }).status ?? (err as { statusCode?: number }).statusCode;
      if (isUnreachable(err)) throw new WorkflowsUnreachableError(err);
      if (status !== 429 || i >= attempts - 1) throw err;
      await new Promise((r) => setTimeout(r, 2 ** i * 500 + Math.random() * 250));
    }
  }
}

/** Thrown when the SDK can't reach the workflows API (usually: local dev server not running). */
export class WorkflowsUnreachableError extends Error {
  constructor(cause: unknown) {
    super(
      process.env.RENDER_USE_LOCAL_DEV === "true"
        ? `Can't reach the local workflow server at ${process.env.RENDER_LOCAL_DEV_URL ?? "http://localhost:8120"}. Start it with: npm run dev:workflows`
        : "Can't reach the Render Workflows API.",
      { cause },
    );
  }
}

function isUnreachable(err: unknown) {
  return err instanceof TypeError && err.message === "fetch failed";
}
