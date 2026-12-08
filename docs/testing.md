# Testing

Every service in Dímelo can be tested on its own, with no Render account, no API keys, and no network. The whole suite runs in about two seconds once Postgres is up.

## Run the tests

```bash
npm test                 # every app, one Vitest run
npm run test:web         # just apps/web
npm run test:workflows   # just apps/workflows
npm run test:db          # just packages/db
npm run test:corpus      # just packages/corpus (no database)
npm run test:watch       # re-run on save
```

Each app also runs alone from its own folder (`npm test -w @dimelo/web`).

### Where Postgres comes from

Tests need a Postgres server they're allowed to create databases on. Pick one:

| Option | How | When |
| --- | --- | --- |
| **Testcontainers** (default) | Nothing to set. A disposable `postgres:16-alpine` container starts for the run and is removed afterwards. | Docker is running. |
| **The dev database's server** | `npm run test:compose` (after `npm run db:up`; uses host port 54329, or `DIMELO_PG_PORT`) | You already have the compose Postgres up and want to skip container startup. |
| **Any server** | `TEST_DATABASE_URL=postgres://user:pass@host:5432/postgres npm test` | CI, or a machine without Docker. The user needs `CREATEDB`. |

Tests never touch your dev database's data. They create their own databases (`dimelo_test_*`) next to it and drop them when done.

## How isolation works

| Layer | Real | Faked |
| --- | --- | --- |
| Postgres | Real Postgres 16, real migrations | – |
| Workflows | The real task and flow code | The task server: tasks run in-process through `task.func` with a fake context |
| Auth | Better Auth itself, in `apps/web/test/auth.test.ts` | Everywhere else: an `x-test-user` header names the signed-in user |
| AI providers | – | Always the fake provider; real calls are blocked |
| Render API | – | `startTask` is a recording stub; the SDK is mocked for the retry tests |

### One database per test file

A Vitest global setup (`packages/testkit/src/global-setup.ts`) runs once per test run:

1. It starts Postgres, or connects to `TEST_DATABASE_URL`.
2. It runs `migrate()` from `@dimelo/db` into a template database. (The corpus is JSON loaded in code, so there is nothing to seed.)

Each test file then calls `createTestDatabase()`, which runs `CREATE DATABASE … TEMPLATE dimelo_test_template`. Cloning takes milliseconds, so every file starts from the same migrated, empty-ledger state and can't see rows written by any other file. Files run in parallel safely.

```ts
import { createTestDatabase, insertUser } from "@dimelo/testkit";

const tdb = await createTestDatabase();   // tdb.url is this file's private database
const pool = createPool(tdb.url);
// ...
await pool.end();
await tdb.drop();
```

### Workflow tasks without Render

`task()` from `@renderinc/sdk/workflows` returns `{ name, func }`, and `func` is the undecorated task body. The SDK's own type docs say this is how tasks are meant to be unit tested, but it ships no test context, so `@dimelo/testkit` provides one:

```ts
import { factInput, fakeTaskContext } from "@dimelo/testkit";
import { recordFacts } from "../src/tasks.js";

const { ctx, calls } = fakeTaskContext({ taskRunId: "trn-test" });
const result = await recordFacts.func(ctx, [factInput({ userId, skill: "recall", correct: true })]);
// calls lists every ctx.run(subtask, ...) the task made; subtasks run inline too.
```

`fakeFlowContext()` does the same for durable flows: `ctx.step` runs inline and is recorded, `ctx.invoke` calls the task body, `ctx.sleep` returns at once, and `failSteps: { transcribe: 1 }` makes a step throw so you can test failure handling. This matters because `render workflows dev` runs tasks only, not flows, so the fake context is the only way to exercise a flow locally.

Task bodies live in `apps/workflows/src/handlers.ts` as plain `(pool, ...args)` functions, so most logic is tested there directly. `tasks.test.ts` then checks the registered wrappers and pins task names, since the web service starts tasks by name string and a rename would otherwise break it silently.

### Zero tokens

Every project loads `@dimelo/testkit/no-network` before its tests. It:

- sets `AI_PROVIDER=fake` and deletes `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `DEEPGRAM_API_KEY` and `RENDER_API_KEY` from the test process, so a key in your shell or `.env` can't be spent;
- replaces `fetch` with one that only allows `localhost`, so any code path that tries to reach a real provider fails the test with "Blocked network call to …" instead of costing money.

### Testing the web service

`apps/web/src/app.ts` exports `createApp({ pool, getUser, authHandler, startTask })`. `server.ts` passes the real Better Auth and Workflows SDK; tests pass a throwaway database, `headerAuth` and `recordingStartTask()` from `apps/web/test/helpers.ts`, then drive the app with Supertest. No port is opened.

## Adding tests to a new app

1. Add `"@dimelo/testkit": "^0.1.0"` to its `devDependencies`.
2. Copy `apps/workflows/vitest.config.ts` and change `name`.
3. Add the folder to `projects` in the root `vitest.config.ts` and a `test:<name>` script to the root `package.json`.
