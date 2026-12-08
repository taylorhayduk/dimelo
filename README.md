# Dímelo

A spoken English-to-Spanish trainer built on [Render Workflows](https://render.com/docs/workflows). You answer out loud, move straight to the next card, and grading happens in the background.

> Work in progress. This is the scaffold: monorepo, schema, auth, and local workflows. The full template README comes later.

## Repo layout

| Path | What it is | Render service |
| --- | --- | --- |
| `apps/web` | Express 5 API and pages, Better Auth (email + password) | Web service |
| `apps/workflows` | Workflow tasks (`dbPing`, `recordVocabFact`) | Workflow service |
| `apps/site` | "How I built this" write-up (VitePress) | Static site |
| `packages/corpus` | Vocab corpus generated from open frequency and Wiktionary data (no LLM) | – |
| `packages/db` | SQL migrations and Postgres helpers (the database holds facts, not the corpus) | – |
| `docs/` | Markdown for the write-up: [build log](docs/journey.md), [friction log](docs/friction-log.md) | – |

## Run it locally

You need Node 22+, Docker, and the [Render CLI](https://render.com/docs/cli) 2.35.0 or later.

```bash
cp .env.example .env
npm install
npm run db:setup          # starts Postgres in Docker and migrates
npm run dev:workflows     # terminal 1: render workflows dev on localhost:8120
npm run dev:web           # terminal 2: http://localhost:3000
```

The dev Postgres listens on host port **54329**, not 5432, so it won't collide with a Postgres you already run (Homebrew, Postgres.app). To use another port, set `DIMELO_PG_PORT` in `.env` and change the port in `DATABASE_URL` to match.

Open http://localhost:3000, sign up, and click **Record ✓**. The web service starts a `recordVocabFact` workflow run, and the run appends the fact to the ledger. **List facts** reads it back. **Workflow → DB ping** checks that a workflow run can reach Postgres.

## Run the tests

```bash
npm test                 # every app (starts a throwaway Postgres in Docker)
npm run test:web         # or test:workflows, test:db: one app on its own
```

Tests use real Postgres (a fresh database per test file), run workflow tasks in-process without Render, fake auth except in one real Better Auth test, and block every network call so they can't spend AI tokens. See [docs/testing.md](docs/testing.md).

## The ledger

`vocab_facts` is append-only, enforced in Postgres: `UPDATE` and `TRUNCATE` are refused by a trigger, and `DELETE` only works in a transaction that runs `SET LOCAL dimelo.allow_ledger_delete = 'on'` (the "reset my ledger" path).
