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

## 8. A Blueprint can't wire its own web service to its own workflow without a user-made API key

- **Area:** Blueprints, Workflows auth
- **Status:** reproduced (docs and Blueprint spec, 2026-12-10)

**Steps to reproduce**

1. Write one `render.yaml` with a web service and a `type: workflow` service.
2. Have the web service call `startTask` / `startFlow` with `@renderinc/sdk`.
3. Look for a way to give the web service a credential from the Blueprint itself, the way `fromDatabase` hands over a connection string.

**Expected:** something like `fromService: { name: my-workflow, type: workflow, property: runToken }`, or an auto-injected, workflow-scoped token, so a one-click template that pairs a web service with its workflow deploys with no manual steps.

**Actual:** the only option is a personal API key with *Workflows: Read* and *Run workflow tasks: Run*, created by hand and entered as a `sync: false` value. Every template that uses Workflows has a manual step that breaks "one click", and that key carries the person's account-wide identity, not just this workflow's.

**Suggested fix:** a Blueprint reference that issues a run-only token scoped to one workflow service. Until then, document the pattern (a `sync: false` `RENDER_API_KEY`, and which permissions it needs) in the Blueprint spec's workflow section.

## 9. Blueprint docs show workflows only in a Python example, with no monorepo or Node guidance

- **Area:** Blueprint spec, Workflows docs
- **Status:** reproduced (docs, 2026-12-10)

**Steps to reproduce:** look up how to declare a Node workflow that shares packages with a web service in an npm workspaces monorepo.

**Expected:** a Node example, plus a note on whether `rootDir` / `buildFilter` behave the same as for web services.

**Actual:** the only example is `runtime: python` with `pip install`. The spec lists what workflows *don't* support (`plan`, Docker fields, previews) but has no worked Node or monorepo example, so you guess that `buildCommand: npm ci` at the repo root plus `startCommand: npm start -w <workspace>` is right.

**Suggested fix:** add a Node example next to the Python one, and one line saying `buildFilter` applies to workflows.

## 10. Plan names in the docs moved from `starter`/`basic-256mb` to compute IDs, but older guides and agent skills still use the old ones

- **Area:** Blueprint spec, pricing page vs. older docs and agent skills
- **Status:** docs reproduced (2026-12-10); whether old names still validate is unconfirmed

**Steps to reproduce:** compare the Blueprint spec (`plan: 0.5c-512mb`, Postgres `0.1c-256mb`) with most Blueprint examples online and what coding agents write by default (`plan: starter`, `plan: basic-256mb`).

**Expected:** one naming scheme, or a mapping table from old names to new.

**Actual:** the spec and pricing page use only the new IDs and never mention the old ones, so you can't tell whether `starter` still validates. An agent trained on older examples will write names the current docs never show.

**Suggested fix:** a short "legacy plan names" table on the Blueprint spec page saying whether old names are still accepted.

## 11. `preDeployCommand` isn't available on free web services, so migrations move into the start command

- **Area:** Blueprints, free plan
- **Status:** reproduced (docs, 2026-12-10)

**Steps to reproduce:** add `preDeployCommand: npm run db:migrate` to a free web service in a template meant to deploy at no cost.

**Expected:** migrations before start on every plan, or a Blueprint warning when the field is ignored.

**Actual:** the spec says the field is for paid services only. A template that wants a free tier has to run migrations in `startCommand` (`npm run db:migrate && npm start`), which runs them on every restart and on every instance.

**Suggested fix:** allow `preDeployCommand` on free services (it runs once per deploy), or have Blueprint validation flag it on a free plan.

## 12. A value declared in `render.yaml` silently overrides the Dashboard on the next sync, env groups included

- **Area:** Blueprints, environment groups
- **Status:** behavior from the docs (2026-12-10); not yet watched happening

**Steps to reproduce**

1. Declare `AI_PROVIDER: fake` in an `envVarGroups` entry so a template deploys keyless.
2. After deploy, change it to `gemini` in the Dashboard to turn on real grading.
3. Push any commit, so the Blueprint syncs.

**Expected:** the Dashboard warns that this variable is managed by a Blueprint, or the sync shows a diff and asks before reverting a value someone changed by hand.

**Actual:** the infrastructure-as-code docs say conflicting Dashboard edits are overwritten by the next sync. Real grading would quietly flip back to the fake grader on the next push, with nothing in the UI to explain why. The docs don't say whether this applies to environment groups the same way as services.

**Suggested fix:** mark Blueprint-managed variables as such in the Dashboard's Environment page, and list reverted values in the sync summary. Template authors need a documented pattern for "default here, override in the Dashboard". Ours is to leave the variable out of `render.yaml` and let the code default it.

## 13. `RENDER_API_KEY` entered at Blueprint creation, but the web service started without it

- **Area:** Blueprint creation, `sync: false` prompts
- **Status:** seen once (2026-12-10), cause unconfirmed

**Steps to reproduce**

1. Deploy a Blueprint whose web service declares `RENDER_API_KEY` with `sync: false`.
2. Enter the key in the creation form.
3. Use the app, which calls `new Render()` on first use.

**Expected:** the service starts with the variable set.

**Actual:** the SDK threw `API token is required... RENDER_API_KEY` at runtime. The person who deployed it believes they entered the key. It may have gone into a different service's field (the form lists `sync: false` variables per service with similar names), or the field may have been left blank without complaint.

**Suggested fix:** in the creation form, show which service each `sync: false` variable belongs to, mark blank ones before deploy, and allow a variable's `description` in `render.yaml` that the form displays. The SDK's error could also say where to set the key on Render. This repo now catches that error and replaces it with one that does.

## 14. "Await only ctx calls" in flows is only enforced on Render, so local dev and tests pass and the deploy fails

- **Area:** Workflows flows, `@renderinc/sdk` durable scheduler, local development
- **Status:** reproduced (2026-12-10)

**Steps to reproduce**

1. Write a flow that does one database read before its first step: `const lesson = await getLesson(db, id); await ctx.step("think", ...)`.
2. Run it with `render workflows dev` (which runs tasks, not flows, so you run it through a task twin) or in unit tests with an inline context. It works.
3. Deploy and start it on Render.

**Expected:** the rule surfaces before deploy: a lint, a dev-mode check, or a local flow runner that enforces it.

**Actual:** the run fails after 1.2 s with `FlowFailedError: The workflow is waiting on something other than a ctx call, such as a timer or a request made outside a step. Await only ctx calls in workflow code.` The message is good, but it's the first time you see it, and only in production. The flow docs mention determinism, yet nothing in local dev checks it, and `render workflows dev` can't run flows at all (entry 7).

**Suggested fix:** let `render workflows dev` run flows with the same scheduler, so the check fires locally. Or export a test context from the SDK that applies the same "blocked outside a ctx call" detection. Until then, this repo's test hands the flow a database pool that throws when it's queried outside a step.

## 15. An environment group's Linked Services list leaves out workflow services

- **Area:** Dashboard, environment groups, workflow services
- **Status:** reproduced (2026-12-10)

**Steps to reproduce**

1. In `render.yaml`, link one environment group from a web service and from a `type: workflow` service (`- fromGroup: dimelo-ai`), and sync the Blueprint.
2. Open the workflow service's **Environment** page: the group is listed under **Linked Environment Groups**, with its variables.
3. Open the group itself under **Environment Groups** and look at **Linked Services**.

**Expected:** both services listed.

**Actual:** only the web service is listed. While debugging why live grading ran on the fake provider, this sent me down the wrong path: I took the group page at its word, decided the Blueprint had skipped the link, and changed `render.yaml` to work around a problem that didn't exist. The real cause was a variable's value (see below), which the group page can't show either, since values are masked until you edit.

**Impact:** about half an hour of debugging the wrong thing, and two commits to `render.yaml` that had to be reverted. Env groups are where people put shared AI settings and keys, so "is this service actually getting the group?" is exactly the question someone asks when production behaves like it has no key. The one page that answers it gives the wrong answer for workflows.

**Suggested fix:** list workflow services in a group's Linked Services, like every other service type. While there, show which group a service's variable comes from on the service page, and whether a service value is overriding a group value.

**What actually made production fake (confirmed):** the first version of the Blueprint declared `AI_PROVIDER: fake` in the group. I later removed it from `render.yaml` so Dashboard edits wouldn't be reset, but removing a variable from a Blueprint doesn't remove it from the group, so `fake` stayed. This repo's workflow service now logs at startup which AI provider it will use (never the key), so the first log line shows it.

## 16. Editing an environment group redeploys linked web services, but not linked workflow services

- **Area:** Dashboard, environment groups, workflow services
- **Status:** reproduced (2026-12-10)

**Steps to reproduce**

1. Link one environment group to a web service and to a workflow service.
2. Change a value in the group (here, `AI_PROVIDER` from `fake` to `gemini`) and save.
3. Watch both services' Events.

**Expected:** both services redeploy with the new value, or the save dialog says which services will and won't pick it up.

**Actual:** only the web service redeployed. The workflow service kept running with the old value until a manual **Deploy latest commit**. Combined with #15 (the group page doesn't list workflow services at all), nothing on the page where you make the change tells you the workflow is still on the old settings.

**Impact:** you fix a setting, the web service redeploys, and it looks done, but every workflow run still uses the old value. For us that meant more lessons written by the fake provider after the "fix".

**Suggested fix:** redeploy linked workflow services on a group edit like other services, or at least list them in the save confirmation with a "redeploy now" option.
