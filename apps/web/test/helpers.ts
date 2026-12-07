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

/** A startTask stand-in that records calls and returns a canned run. */
export function recordingStartTask(result: { status?: string; results?: unknown[] } = {}) {
  const calls: { name: string; args: unknown[] }[] = [];
  let n = 0;
  const startTask = async (name: string, args: unknown[]) => {
    calls.push({ name, args });
    const taskRunId = `trn-fake-${++n}`;
    return {
      taskRunId,
      get: async () => ({ id: taskRunId, status: result.status ?? "completed", results: result.results ?? [] }),
    };
  };
  return { calls, startTask: startTask as never };
}
