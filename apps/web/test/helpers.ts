import type { Request } from "express";
import type { SessionUser } from "../src/app.js";

/**
 * Fake auth: the signed-in user is whoever the `x-test-user` header names.
 * No header means signed out. Real Better Auth is covered in auth.test.ts.
 */
export const headerAuth = async (req: Request): Promise<SessionUser | null> => {
  const id = req.header("x-test-user");
  return id ? { id, email: `${id}@example.test` } : null;
};

/** startTask and startFlow stand-ins that record calls and return canned runs. */
export function recordingStartTask(result: { status?: string; results?: unknown[] } = {}) {
  const calls: { name: string; args: unknown[]; idempotencyKey?: string }[] = [];
  let n = 0;
  const startTask = async (name: string, args: unknown[]) => {
    calls.push({ name, args });
    const taskRunId = `trn-fake-${++n}`;
    return {
      taskRunId,
      get: async () => ({ id: taskRunId, status: result.status ?? "completed", results: result.results ?? [] }),
    };
  };
  const startFlow = async (name: string, args: unknown[], opts: { idempotencyKey?: string } = {}) => {
    calls.push({ name, args, ...opts });
    return { flowRunId: `frn-fake-${++n}` };
  };
  return { calls, startTask: startTask as never, startFlow: startFlow as never };
}

/** Just the workflow starters from recordingStartTask(), for createApp. */
export const pick = ({ startTask, startFlow }: ReturnType<typeof recordingStartTask>) => ({ startTask, startFlow });
