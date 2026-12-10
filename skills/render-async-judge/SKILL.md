---
name: render-async-judge
description: Add a "create now, judge later" pipeline to a Node/TypeScript web app on Render using Render Workflows. Use when a user action (an answer, an upload, a submission) needs slow or flaky AI work (transcription, LLM grading, extraction) that the user should never wait for, or when adding a type: workflow service to a render.yaml next to a web service.
---

# Render async judge

Pattern: the web service saves the input, starts a Render Workflows **flow** with only an ID, and returns at once. The flow does the slow steps with retries, writes the result exactly once, and the page picks it up. Reference implementation: the Dímelo repo (`apps/web/src/workflows.ts`, `apps/web/src/grading.ts`, `apps/workflows/src/tasks.ts`, `render.yaml`).

## Verify before writing code

Workflows is in beta and moves fast. Before writing anything:

1. Read https://render.com/docs/workflows/all.
2. Check the installed `@renderinc/sdk` version, and confirm the `flow`, `task`, `ctx.step` and `startFlow` signatures from its type definitions (`node_modules/@renderinc/sdk/dist/**/*.d.ts`), not from memory.
3. Check the Render CLI: `render --version` must be 2.35.0 or later for `render workflows dev`.

If the docs and this skill disagree, the docs win. Say which one you followed.

## Steps

1. **Save first, then start.** Write a row (for example `attempts`) holding the input and its status (`pending`). Large payloads such as audio stay in Postgres or object storage. Run arguments are capped at 4 MB, and run history is visible in the Dashboard.
2. **Start the flow with an ID and an idempotency key.** Use `new Render().workflows.startFlow("<workflow-service-name>/<flow>", [id], { idempotencyKey })`. Make the key the row ID, plus a counter if the item can be re-run after a failure. Retry only on HTTP 429, with exponential backoff and jitter, because the run API rate limit isn't queued. Create the `Render` client lazily: it throws at construction without `RENDER_API_KEY`.
3. **Define the flow as steps.** One `ctx.step` per external call, each with its own `retry: { maxRetries, waitDurationMs, backoffScaling }`. Step results are persisted, so a replay doesn't pay for finished steps again. Catch `StepError` at the end and mark the row failed in a final step, so the UI stops waiting.
4. **Make the write exactly-once.** The last step moves the row from `pending` to `done` and writes results in one transaction, guarded by `WHERE status = 'pending'`. A replay then writes nothing twice.
5. **Throw only what a retry can fix.** For bad input, return `{ ok: false, reason }` instead of throwing. Retrying a bad ID just burns time.
6. **Ship a keyless fake provider** behind an env var (`AI_PROVIDER` unset means fake), with random latency, so a fresh fork deploys and demos with no API keys. Add a daily spend guard and a per-call token cap for real providers.
7. **Local dev.** `render workflows dev -- <start command>` runs tasks but not flows (as of CLI 2.35). Keep the flow body a plain function, and register a task twin that runs it through an inline `FlowContext`. Start the twin when `RENDER_USE_LOCAL_DEV=true`.
8. **Blueprint.** Add a `type: workflow` service with `runtime: node`, a `region` that matches the database (for the private network), and no `plan` (compute is set per task in code). Give it `DATABASE_URL` via `fromDatabase`. The web service needs `RENDER_API_KEY` as `sync: false`, created with Workflows read and run-task permissions. Add a `buildFilter` per service in a monorepo.
9. **Test without Render.** Call `myTask.func(fakeCtx, ...args)` with a small fake `TaskContext`/`FlowContext` that runs steps inline. Block outbound network in tests so they can't spend tokens.

## Done when

- Submitting returns in under 200 ms, with no model call on the request path.
- Five quick submissions produce five runs in the Dashboard, and results land in the UI in completion order.
- Killing a provider mid-run leads to retries, then either a result or a clean `failed` row. Never a duplicate.
- `render.yaml` deploys from a fresh fork with only `RENDER_API_KEY` entered.
