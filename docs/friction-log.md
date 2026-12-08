# Friction log

Every rough edge found while building on Render, written up like an alpha-test report: steps to reproduce, expected vs. actual, and a suggested fix. Each entry says whether it was reproduced or is still unconfirmed.

## 1. Local workflow server unreachable surfaces as a bare `fetch failed`

- **Area:** `@renderinc/sdk` 1.14.0, client in local dev mode
- **Status:** reproduced

**Steps to reproduce**

1. Set `RENDER_USE_LOCAL_DEV=true` in a web service.
2. Don't start `render workflows dev`.
3. Call `new Render().workflows.startTask("my-workflow/myTask", [])`.

**Expected:** an error that says the SDK is in local dev mode, which URL it tried (`http://localhost:8120`), and how to start the local server.

**Actual:** `TypeError: fetch failed`, with the real cause (`ECONNREFUSED`) buried in `err.cause`. Nothing mentions local dev mode, so it reads like a network or auth problem.

**Suggested fix:** in local dev mode, wrap connection errors in a typed error (for example `LocalDevServerUnreachableError`) whose message names the URL and `render workflows dev -- <start command>`.

**Workaround in this repo:** `apps/web/src/workflows.ts` catches it and returns a 503 with that message.

## 2. CLI command for starting a local run differs between the docs and the SDK README

- **Area:** docs vs. `@renderinc/sdk` README
- **Status:** unconfirmed (couldn't run the CLI yet, see entry 3)

**Steps to reproduce:** compare the two sources.

- Workflows docs, local development: `render workflows tasks runs start calculateSquare -o text --input='[3]' --local`
- SDK README, "Run the Local Task Server": `render workflows tasks start <task name> --local`

**Expected:** one command, the same in both places.

**Actual:** two different subcommand paths (`tasks runs start` vs. `tasks start`). A reader, or a coding agent, copying from the README may get an unknown-command error.

**Suggested fix:** align the README with the docs, or document `tasks start` as an alias if it is one.

## 3. Render CLI isn't installable without GitHub release assets or Homebrew

- **Area:** Render CLI distribution, local Workflows dev
- **Status:** reproduced in a sandboxed agent environment

**Steps to reproduce**

1. Use an environment where npm works but github.com release downloads are blocked (common for coding-agent sandboxes and locked-down CI).
2. Try to install the Render CLI to run `render workflows dev`.

**Expected:** an install path that works wherever the SDK installs, since `render workflows dev` is the only way to run tasks locally.

**Actual:** no install path. The SDK installs from npm, but the local task server it depends on can't be installed, so workflow code can't be exercised locally.

**Suggested fix:** publish the CLI (or just the local workflow server) as an npm package, such as `npx @render/cli workflows dev`, the way many platform CLIs do. That also makes it a `devDependency` that pins its version alongside the SDK.

## 4. No guidance or test context for unit testing workflow tasks

- **Area:** Workflows docs, `@renderinc/sdk` 1.14.0
- **Status:** reproduced

**Steps to reproduce**

1. Write a task with `task({ name }, async (ctx, ...args) => …)` that calls `ctx.run(otherTask, …)`, or a flow that uses `ctx.step`.
2. Look for how to test it in a normal test runner (Vitest, Jest, pytest).

**Expected:** a "Testing your tasks" section in the docs, and a test context exported by the SDK (for example `createTestTaskContext()` / `createTestFlowContext()` from `@renderinc/sdk/workflows/testing`) that runs subtasks and steps inline.

**Actual:** the local development page covers `render workflows dev` and the CLI only, and says nothing about unit tests. The only hint is a doc comment on `TaskDefinition.func` in the SDK's type definitions: "Invoke it directly to run the task in-process against a context you supply, which is how tasks are exercised in unit tests." No such context is exported, so every project writes its own fake `TaskContext`/`FlowContext`. Flows are also unsupported by the local dev server, so without a fake context a flow can't be run locally at all.

**Suggested fix:** export a small in-process test context from the SDK, and add a testing section to the docs that shows calling `myTask.func(ctx, …)`.

**Workaround in this repo:** `packages/testkit/src/workflows.ts` (about 60 lines), described in [Testing](./testing.md).

## 5. `new Render()` throws at construction without `RENDER_API_KEY`

- **Area:** `@renderinc/sdk` 1.14.0 client
- **Status:** reproduced

**Steps to reproduce**

1. In a web service, write `const render = new Render();` at module level (the pattern in the SDK README).
2. Import that module from a test, a script, or any process that has no `RENDER_API_KEY` and doesn't set `RENDER_USE_LOCAL_DEV=true`.

**Expected:** construction succeeds, and a missing token fails the first API call with a clear error.

**Actual:** `RenderError: API token is required` is thrown at import time, so every module that transitively imports the client fails to load, including test files that never start a run.

**Suggested fix:** check the token lazily on the first request, or document constructing the client on first use.

**Workaround in this repo:** `apps/web/src/workflows.ts` creates the client on first use.

## 6. The CLI docs don't say Workflows local dev needs CLI 2.35.0+, or how to check your version

- **Area:** docs, [CLI](https://render.com/docs/cli) vs. [Workflows local development](https://render.com/docs/workflows)
- **Status:** reproduced (first run on a fresh Mac: `sh: render: command not found`)

**Steps to reproduce**

1. Start from the Workflows docs or the TypeScript SDK README, install `@renderinc/sdk` from npm, and follow "Run the Local Task Server": `render workflows dev -- npm start`.
2. On a machine without the Render CLI, the command fails with `render: command not found`.
3. Open the CLI page to install it.

**Expected:** the SDK README and the top of the Workflows local-dev section say up front that local dev needs the Render CLI, with an install command and the minimum version. The CLI page shows how to check the installed version.

**Actual:**

- The SDK README shows `render workflows dev` with no install step and no version. A developer coming from npm has no reason to expect a separate binary.
- The Workflows docs say to confirm version 2.35.0 or later with `render --version`, but the CLI page never mentions 2.35.0. It also doesn't document `render --version`: it says to run `render` with no arguments to confirm the install.
- So someone with an older CLI from an earlier project has no signal to upgrade until a `workflows` subcommand fails.

**Suggested fix:** add a one-line prerequisite with the install command and "2.35.0+" to the SDK README's local dev section. Document `render --version` on the CLI page, and list the minimum version per feature (Workflows local dev: 2.35.0). Better still, have `render workflows dev` print an upgrade hint when the CLI is too old.

**Workaround in this repo:** `scripts/check-render-cli.mjs` runs before `npm run dev:workflows`. It prints the right install command for your OS if `render` is missing, or an upgrade command if it's older than 2.35.0.

## 7. The local task server can't run flows, and the SDK README doesn't say so

- **Area:** [Workflows local development](https://render.com/docs/workflows-local-development), `@renderinc/sdk` 1.14.0 README
- **Status:** found while building `gradeAnswer`; confirmed in the docs, not yet reproduced against the CLI

**Steps to reproduce**

1. Define a flow with `flow({ name: "gradeAnswer" }, async (ctx, id) => { await ctx.step(...) })`, following the SDK README's "Flows" section.
2. Run `render workflows dev -- npm run dev` and start it from the web service with `render.workflows.startFlow("…/gradeAnswer", [id])` and `RENDER_USE_LOCAL_DEV=true`.

**Expected:** the flow runs locally like a task does, or the SDK README's Flows section says up front that local dev doesn't support flows yet and suggests what to do instead.

**Actual:** the local development page says the local task server "does not yet support flows (tasks only)". The SDK README documents flows and `render workflows dev` side by side and never mentions the gap. Flows are the feature you most want to try locally (steps, retries, replay), and there are no preview environments for workflows either, so the first real run of a flow is on Render.

**Suggested fix:** one line in the SDK README's Flows section linking to the limitation. Better: have the local server run a flow's steps inline (no durability), and have `startFlow` against the local server fail with a clear "flows aren't supported locally yet" message.

**Workaround in this repo:** the flow body is a plain function. `gradeAnswerLocal` is a task that runs that same body through an inline `FlowContext` (`apps/workflows/src/inline.ts`: same step retries, `StepError` on failure, nothing recorded), and `startFlow` in `apps/web/src/workflows.ts` starts the task instead when `RENDER_USE_LOCAL_DEV=true`.
