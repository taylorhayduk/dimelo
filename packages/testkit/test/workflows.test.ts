import { describe, it, expect } from "vitest";
import { task, flow } from "@renderinc/sdk/workflows";
import { fakeTaskContext, fakeFlowContext } from "../src/workflows.js";

const square = task({ name: "square" }, (_ctx, n: number) => n * n);
const sumOfSquares = task({ name: "sumOfSquares" }, async (ctx, a: number, b: number) =>
  (await ctx.run(square, a)) + (await ctx.run(square, b)),
);
const pipeline = flow({ name: "pipeline" }, async (ctx, n: number) => {
  const t = await ctx.step("transcribe", (x: number) => `heard ${x}`, [n]);
  const sq = await ctx.invoke(square, [n]);
  return { t, sq };
});

describe("fake workflow contexts", () => {
  it("runs a task and its subtasks in-process", async () => {
    const { ctx, calls } = fakeTaskContext();
    expect(await sumOfSquares.func(ctx, 3, 4)).toBe(25);
    expect(calls.map((c) => c.name)).toEqual(["square", "square"]);
  });

  it("runs a flow's steps in order and can inject step failures", async () => {
    const ok = fakeFlowContext();
    expect(await pipeline.func(ok.ctx as never, 5)).toEqual({ t: "heard 5", sq: 25 });
    expect(ok.stepNames()).toEqual(["transcribe"]);

    const bad = fakeFlowContext({ failSteps: { transcribe: 1 } });
    await expect(pipeline.func(bad.ctx as never, 5)).rejects.toThrow(/transcribe/);
  });
});
