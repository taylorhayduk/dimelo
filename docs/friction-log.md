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
