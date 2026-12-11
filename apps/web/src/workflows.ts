import { Render } from "@renderinc/sdk";

// RENDER_USE_LOCAL_DEV=true points the SDK at `render workflows dev` (localhost:8120).
// In production it uses RENDER_API_KEY against api.render.com.
// Created on first use: `new Render()` throws without RENDER_API_KEY (unless in
// local dev mode), and importing this module shouldn't need a key.
let client: Render | undefined;
const render = () => {
  try {
    return (client ??= new Render());
  } catch (err) {
    // The SDK's own message ("API token is required...") doesn't say where to set it.
    if (!process.env.RENDER_API_KEY) throw new WorkflowsUnreachableError(err, MISSING_KEY);
    throw err;
  }
};

export const MISSING_KEY =
  "Grading is off: RENDER_API_KEY isn't set on the web service. Add a Render API key with Workflows read and run permissions in the service's Environment settings and save. Render redeploys with it.";
const slug = process.env.WORKFLOW_SLUG ?? "dimelo-workflows";

/**
 * Start a task run and return its ID without waiting for the result.
 * Root-level run triggers are rate limited, and a 429 is rejected, not queued,
 * so retry with exponential backoff and jitter.
 */
export async function startTask(name: string, args: unknown[], attempts = 5) {
  return withBackoff(() => render().workflows.startTask(`${slug}/${name}`, args), attempts);
}

/**
 * Start a flow run (a durable, step-by-step workflow) and return without waiting.
 * The idempotency key makes a retried start return the first run instead of a
 * second one, so the backoff below can't grade an answer twice.
 */
export async function startFlow(name: string, args: unknown[], opts: { idempotencyKey?: string } = {}, attempts = 5) {
  // `render workflows dev` runs tasks but not flows yet, so locally start the task
  // twin that runs the same steps inline (apps/workflows/src/tasks.ts).
  const twin = LOCAL_TWINS[name];
  if (process.env.RENDER_USE_LOCAL_DEV === "true" && twin) {
    const run = await startTask(twin, args, attempts);
    return { flowRunId: run.taskRunId };
  }
  const run = await withBackoff(() => render().workflows.startFlow(`${slug}/${name}`, args, opts), attempts);
  return { flowRunId: run.id };
}

/** Flows and the task that stands in for each under `render workflows dev`. */
const LOCAL_TWINS: Record<string, string> = { gradeAnswer: "gradeAnswerLocal", buildLesson: "buildLessonLocal" };

async function withBackoff<T>(start: () => Promise<T>, attempts: number): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await start();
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
  constructor(cause: unknown, message?: string) {
    super(
      message ??
      (process.env.RENDER_USE_LOCAL_DEV === "true"
        ? `Can't reach the local workflow server at ${process.env.RENDER_LOCAL_DEV_URL ?? "http://localhost:8120"}. Start it with: npm run dev:workflows`
        : "Can't reach the Render Workflows API."),
      { cause },
    );
  }
}

function isUnreachable(err: unknown) {
  return err instanceof TypeError && err.message === "fetch failed";
}

/** A flow run's status and error, for the lesson page. Null in local dev (runs there are tasks). */
export async function getFlowRun(runId: string): Promise<{ status: string; error?: string } | null> {
  if (process.env.RENDER_USE_LOCAL_DEV === "true") return null;
  const run = await render().workflows.getFlowRun(runId);
  return { status: String(run.status), error: run.error ?? undefined };
}
