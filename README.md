# Dímelo: a spoken Spanish trainer on Render Workflows

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/taylorhayduk/dimelo)

Dímelo drills English → Spanish out loud. You say an answer and go straight to the next card. Transcription and grading run in the background on [Render Workflows](https://render.com/docs/workflows), and each grade lands back in the page the moment it's done, often out of order.

It deploys with no AI keys. The default `fake` provider simulates transcripts and grades, with random delays, so you can watch five answers come back in a different order than you gave them.

## What you can build

Use this as a starting point for any app where a person acts fast and an AI checks their work later: language drills, interview practice, code katas, flashcards graded by a model. The pattern is the same: save the input, start a durable workflow with an ID, stream the result back.

## Key features

- **Never wait on a model.** The web service saves the attempt and starts a `gradeAnswer` flow with only the attempt ID (workflow arguments are capped at 4 MB). It returns at once.
- **Durable, retried steps.** The flow runs transcribe → grade → record. Each step retries on its own, and a replay doesn't pay again for a step that already finished.
- **Results as they finish.** The page polls each pending attempt and flips its chip to ✓ or ✗, in whatever order runs complete.
- **An append-only ledger.** Postgres keeps one immutable fact per attempt and item. Triggers refuse `UPDATE` and `TRUNCATE`.
- **"What to study next" is a pure fold.** A deterministic reducer replays the ledger into per-item state, and a scheduler ranks due items. Both are pure modules in `packages/fold` with unit tests: the state rebuilds from the ledger alone.
- **An agent that writes your lesson.** A `buildLesson` flow runs a model in a loop with three tools (your weak spots from the ledger, corpus lookups, web search). It decides what to call and when it's done, then writes a markdown lesson. Each model turn and tool call is a recorded step with retries.
- **Swappable AI with a spend guard.** `AI_PROVIDER` picks fake, Gemini, OpenAI or Groq. Every paid call checks a daily budget in Postgres and a per-call token cap.

## Architecture

```mermaid
flowchart LR
  B[Browser] -- "answer (audio or text)" --> W[Web service<br/>Express + Better Auth]
  W -- "save attempt" --> DB[(Render Postgres)]
  W -- "startFlow(attemptId)" --> WF[Workflow service]
  subgraph WF[Workflow service: dimelo-workflows]
    direction TB
    T[transcribe] --> G[grade] --> R[record facts]
    C[generateCards task]
  end
  WF -- "private network" --> DB
  B -- "poll results" --> W
  S[Static site<br/>build write-up] -.-> B
```

## Use cases

- A demo of Render Workflows' flows, step retries and fan-out, small enough to read in an afternoon.
- A template for "fire and forget" AI grading behind a web app.
- A reference Blueprint that pairs a web service, a workflow service, Postgres and a static site in one npm workspaces monorepo.

## What's included

| Service | Type | What it does | Plan in `render.yaml` |
| --- | --- | --- | --- |
| `dimelo-web` | Web service (Node) | Pages, API, auth, starts workflow runs | `free` (or `0.5c-512mb`, $7/mo) |
| `dimelo-workflows` | Workflow | `gradeAnswer` and `buildLesson` flows, `generateCards` task | per-second compute, a few cents a month at demo use |
| `dimelo-db` | Render Postgres | Attempts, append-only ledger, rounds, cards, AI spend | `free` (or `0.1c-256mb`, $6/mo) |
| `dimelo-docs` | Static site | Step-by-step tutorial, build log and friction log | free |
| `dimelo-writeup` | Static site | "How I built Dímelo on Render", the story and architecture ([`apps/writeup`](apps/writeup)) | free |
| `dimelo-ai` | Environment group | The web service's AI settings (the workflow service declares its own) | – |

## Deploy it

1. Click **Deploy to Render** above (or fork this repo, then **New → Blueprint** in the Render Dashboard).
2. Render asks for one value, `RENDER_API_KEY`. Create it in **Account Settings → API Keys**. The web service uses it to start workflow runs.
3. Click **Deploy Blueprint**.

## Next steps

1. **Open the web service URL and sign up.** Expected: the placement round starts and grades appear within a few seconds.
2. **Answer five cards quickly.** Expected: the pending chips flip to ✓/✗ out of order. In the Dashboard, the workflow service shows five `gradeAnswer` runs, each with three steps.
3. **Switch to real grading.** In the Dashboard, set `AI_PROVIDER=gemini` and `GEMINI_API_KEY` in **dimelo-workflows → Environment** (it's the only service that calls a model), and `AI_PROVIDER=gemini` in the `dimelo-ai` group for the web service ([docs/providers.md](docs/providers.md)). Don't put `AI_PROVIDER` in `render.yaml`: a Blueprint sync would reset it. Expected: real transcripts and grades, stopped for the day once spend reaches `AI_DAILY_BUDGET_USD` ($1 by default).
4. **Add a nightly deck.** Workflows have no built-in schedule, so add a Cron Job that calls `generateCards`. Not included yet.

## Learn more

- [Build log](docs/journey.md): what was built, in what order, and what broke.
- [Friction log](docs/friction-log.md): rough edges in Render Workflows and Blueprints, written as alpha-test reports.
- [`llms.txt`](llms.txt): a map of the repo for coding agents.

## Run it locally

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

### Start everything

```bash
cp .env.example .env
npm install
npm run db:setup          # starts Postgres in Docker and migrates
npm run dev:workflows     # terminal 1: render workflows dev on localhost:8120
npm run dev:web           # terminal 2: http://localhost:3000
```

The dev Postgres listens on host port **54329**, not 5432, so it won't collide with a Postgres you already run (Homebrew, Postgres.app). To use another port, set `DIMELO_PG_PORT` in `.env` and change the port in `DATABASE_URL` to match.

Open http://localhost:3000, sign up, and answer a few cards. Locally, `render workflows dev` runs tasks but not flows, so the web service starts `gradeAnswerLocal`, a task that runs the same three steps inline.

## Run the tests

```bash
npm test                 # every app (starts a throwaway Postgres in Docker)
npm run test:web         # or test:workflows, test:db: one app on its own
```

Tests use real Postgres (a fresh database per test file), run workflow tasks in-process without Render, fake auth except in one real Better Auth test, and block every network call so they can't spend AI tokens. See [docs/testing.md](docs/testing.md).

## How the ledger works

`facts` holds one row per (attempt, item, skill) and knows nothing about the language: item ids like `es:vocab:casa:noun`, skills and error tags are validated in code against each corpus's `corpus.json`. It's append-only, enforced in Postgres: `UPDATE` and `TRUNCATE` are refused by a trigger, and `DELETE` only works in a transaction that runs `SET LOCAL dimelo.allow_ledger_delete = 'on'` (the "reset my ledger" path).
