// startTask's retry policy, with the Render SDK mocked. Root-level run
// triggers can answer 429, which Render rejects rather than queues.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const sdkStartTask = vi.fn();
vi.mock("@renderinc/sdk", () => ({
  Render: class {
    workflows = { startTask: sdkStartTask };
  },
}));

const { startTask, WorkflowsUnreachableError } = await import("../src/workflows.js");
const rateLimited = Object.assign(new Error("Too Many Requests"), { status: 429 });

beforeEach(() => {
  sdkStartTask.mockReset();
  vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

describe("startTask", () => {
  it("prefixes the workflow slug", async () => {
    sdkStartTask.mockResolvedValue({ taskRunId: "trn-1" });
    await startTask("dbPing", []);
    expect(sdkStartTask).toHaveBeenCalledWith("dimelo-workflows/dbPing", []);
  });

  it("retries 429s with backoff, then succeeds", async () => {
    sdkStartTask.mockRejectedValueOnce(rateLimited).mockRejectedValueOnce(rateLimited).mockResolvedValue({ taskRunId: "trn-2" });
    const run = startTask("dbPing", []);
    await vi.runAllTimersAsync();
    await expect(run).resolves.toEqual({ taskRunId: "trn-2" });
    expect(sdkStartTask).toHaveBeenCalledTimes(3);
  });

  it("gives up after the last attempt", async () => {
    sdkStartTask.mockRejectedValue(rateLimited);
    const run = startTask("dbPing", [], 3);
    const assertion = expect(run).rejects.toBe(rateLimited);
    await vi.runAllTimersAsync();
    await assertion;
    expect(sdkStartTask).toHaveBeenCalledTimes(3);
  });

  it("does not retry other errors", async () => {
    const boom = Object.assign(new Error("Bad Request"), { status: 400 });
    sdkStartTask.mockRejectedValue(boom);
    await expect(startTask("dbPing", [])).rejects.toBe(boom);
    expect(sdkStartTask).toHaveBeenCalledTimes(1);
  });

  it("turns 'fetch failed' into WorkflowsUnreachableError", async () => {
    sdkStartTask.mockRejectedValue(new TypeError("fetch failed"));
    await expect(startTask("dbPing", [])).rejects.toBeInstanceOf(WorkflowsUnreachableError);
  });
});
