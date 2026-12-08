// A FlowContext that runs steps inline, in this process: steps retry per their
// policy (with the same backoff) and a step that fails for good throws StepError.
// Nothing is recorded, so there's no replay.
//
// Why: `render workflows dev` runs tasks only, not flows (Render's local
// development docs: "does not yet support flows"). Locally the web service starts
// the gradeAnswerLocal task instead, which runs the same flow body through this.
import { StepError, type FlowContext, type Retry } from "@renderinc/sdk/workflows";

export function inlineFlowContext(runId: string): FlowContext {
  const ctx = {
    metadata: { flowRunId: runId },
    async step(name: string, fn: (...a: unknown[]) => unknown, argsOrOpts?: unknown, maybeOpts?: { retry?: Retry }) {
      const args = Array.isArray(argsOrOpts) ? argsOrOpts : [];
      const retry = (Array.isArray(argsOrOpts) ? maybeOpts : (argsOrOpts as { retry?: Retry } | undefined))?.retry;
      for (let attempt = 0; ; attempt++) {
        try {
          // Round-trip through JSON, like a recorded step: a Date comes back as a string.
          const out = await fn(...args);
          return out === undefined ? undefined : JSON.parse(JSON.stringify(out));
        } catch (err) {
          if (attempt >= (retry?.maxRetries ?? 0)) throw new StepError(StepError.serialize(err), name);
          const wait = (retry?.waitDurationMs ?? 0) * (retry?.backoffScaling ?? 1) ** attempt;
          await new Promise((r) => setTimeout(r, wait));
        }
      }
    },
    async invoke() {
      throw new Error("inlineFlowContext doesn't support ctx.invoke");
    },
    async sleep(duration: unknown) {
      const ms = typeof duration === "number" ? duration : Number.parseInt(String(duration), 10) * ({ ms: 1, s: 1e3, m: 6e4, h: 36e5, d: 864e5 } as Record<string, number>)[String(duration).replace(/^\d+/, "")]!;
      await new Promise((r) => setTimeout(r, ms));
    },
  };
  return ctx as unknown as FlowContext;
}
