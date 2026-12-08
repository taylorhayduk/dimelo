# 1. Scaffold the repo <Status state="done" />

The goal of this step is a repo that runs the whole stack on your laptop: an Express web service, Postgres in Docker, and the workflow service under Render's local dev server. No Render account and no API keys.

## A monorepo, one folder per service

Render can deploy several services from one repo. Give each service its own directory, then set `rootDir` and `buildFilter` per service so a push only redeploys what changed ([Render's monorepo guide](https://render.com/docs/monorepo-support)).

```
apps/web         Express 5 + Better Auth        → Web Service
apps/workflows   Render Workflows tasks         → Workflow
apps/site        This tutorial (VitePress)      → Static Site
packages/db      SQL migrations, helpers        (shared)
docs/            Markdown this site renders
```

The root `package.json` lists npm workspaces explicitly (`apps/web`, `apps/workflows`, `packages/db`). The site stays out of the workspaces with its own lockfile, so its static build installs VitePress and nothing else.

## Your first workflow task

A workflow service is a Node process that registers tasks with the Render SDK. Each task gets a `TaskContext` first, and you set retries and a timeout on the task itself:

```ts
import { task, type TaskContext } from "@renderinc/sdk/workflows";

export const recordFacts = task(
  { name: "recordFacts", timeoutSeconds: 30,
    retry: { maxRetries: 3, waitDurationMs: 500, backoffScaling: 2 } },
  async function recordFacts(ctx: TaskContext, facts: FactInput[]) {
    return { taskRunId: ctx.metadata.taskRunId, ...(await handlers.recordFacts(db(), facts)) };
  },
);
```

There's no `start()` call. When Render, or `render workflows dev` locally, sets `RENDER_SDK_SOCKET_PATH`, the SDK starts the task server by itself, so the entry file just imports the tasks.

::: tip Pass IDs, not payloads
Workflow run arguments are capped at 4 MB. Dímelo passes small JSON (IDs and short strings) and lets the task read anything big from Postgres.
:::

## Starting a run from the web service

The web service starts runs through the SDK client, naming the task as `<workflow-slug>/<task>`:

```ts
import { Render } from "@renderinc/sdk";

const run = await new Render().workflows.startTask("dimelo-workflows/recordFacts", [facts]);
```

Locally, set `RENDER_USE_LOCAL_DEV=true` and the client talks to the dev server on `localhost:8120` instead of Render's API.

## Run it

### Prerequisites

- Node 22 or later
- Docker (for the dev Postgres)
- The [Render CLI](https://render.com/docs/cli), version **2.35.0 or later**. `render workflows dev` is the only way to run workflow tasks locally.

  ```bash
  brew update && brew install render        # macOS
  winget install render.cli                 # Windows
  curl -fsSL https://raw.githubusercontent.com/render-oss/cli/refs/heads/main/bin/install.sh | sh   # Linux
  ```

  `npm run dev:workflows` checks for it first and prints these steps if it's missing or too old.

```bash
cp .env.example .env
npm install
npm run db:setup          # Postgres in Docker on host port 54329, then migrate
npm run dev:workflows     # terminal 1: render workflows dev on localhost:8120
npm run dev:web           # terminal 2: http://localhost:3000
```

**Expected result:** open http://localhost:3000, sign up, and click **Record ✓**. The web service starts a `recordFacts` run, the run appends a fact, and **List facts** shows it. **Workflow → DB ping** proves a run can reach Postgres. In the `render workflows dev` terminal you'll see each run as `Task running: trn-… (recordFacts)` followed by its result. (Verified on macOS with Render CLI and Docker Desktop, December 2026.)

<Screenshot name="local-dev-three-terminals" caption="Postgres, the web service, and render workflows dev side by side" />

## Auth, the lazy way

Hosted auth would need an account and API keys, which breaks the "deploys from a fresh fork with no keys" promise. [Better Auth](https://www.better-auth.com) runs as a library inside Express and keeps users and sessions in the same Postgres. It needs one secret, which a Blueprint can generate with `generateValue: true`.

::: info Still to verify
The local workflow server hasn't been run on a laptop yet (see the [build log](/journey)). This step moves to **Built** once it has.
:::
