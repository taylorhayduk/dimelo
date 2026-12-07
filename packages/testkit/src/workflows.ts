/**
 * Fake Render Workflows contexts, for running tasks and flows in-process.
 *
 * The SDK's `task()` and `flow()` return a definition whose `.func` is the
 * undecorated function body (`TaskDefinition.func`'s own doc comment says this
 * is how tasks are exercised in unit tests). The SDK ships no test context, so
 * these stand in for it. Nothing here talks to Render or `render workflows dev`.
 */
import type { TaskContext, TaskDefinition } from "@renderinc/sdk/workflows";

export interface RecordedCall {
  kind: "run" | "invoke" | "step" | "sleep";
  name: string;
  args: unknown[];
}

/** A TaskContext whose `ctx.run(sub, …)` calls the subtask's body inline. */
export function fakeTaskContext(opts: { taskRunId?: string } = {}) {
  const calls: RecordedCall[] = [];
  const ctx: TaskContext = {
    metadata: { taskRunId: opts.taskRunId ?? "trn-test", rootTaskRunId: opts.taskRunId ?? "trn-test" },
    async run<A extends unknown[], R>(task: TaskDefinition<A, R>, ...args: A): Promise<R> {
      calls.push({ kind: "run", name: task.name, args });
      return task.func(ctx, ...args) as Promise<R>;
    },
  } as TaskContext;
  return { ctx, calls };
}

/**
 * A FlowContext that runs steps inline and records them.
 *
 * `failSteps` makes a named step throw on its first N attempts, so you can test
 * how a flow behaves when transcription or grading fails.
 */
export function fakeFlowContext(opts: { flowRunId?: string; failSteps?: Record<string, number> } = {}) {
  const calls: RecordedCall[] = [];
  const failuresLeft = { ...(opts.failSteps ?? {}) };
  const { ctx: taskCtx } = fakeTaskContext();

  const ctx = {
    metadata: { flowRunId: opts.flowRunId ?? "frn-test" },
    async step(name: string, fn: (...a: unknown[]) => unknown, argsOrOpts?: unknown) {
      const args = Array.isArray(argsOrOpts) ? argsOrOpts : [];
      calls.push({ kind: "step", name, args });
      if ((failuresLeft[name] ?? 0) > 0) {
        failuresLeft[name]!--;
        throw new Error(`fake failure in step ${name}`);
      }
      return await fn(...args);
    },
    async invoke(task: TaskDefinition, args: unknown[] = []) {
      calls.push({ kind: "invoke", name: task.name, args });
      return await task.func(taskCtx, ...args);
    },
    async sleep(duration: unknown) {
      calls.push({ kind: "sleep", name: "sleep", args: [duration] });
    },
  };
  return { ctx, calls, stepNames: () => calls.filter((c) => c.kind === "step").map((c) => c.name) };
}
