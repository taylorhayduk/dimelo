---
outline: [2, 3]
---

# How I built Dímelo on Render

Dímelo is a Spanish trainer with one rule: **you never wait for the computer.** You see "the house", you say *la casa* out loud, and the next card is already on screen. Somewhere behind you, a Render Workflows run is transcribing your answer, grading it, and writing the result into Postgres. When it's done, a little chip flips to ✓ or ✗. If you answer five cards fast, the five grades come back in whatever order they finish, which is my favorite part of the demo.

This is the story of building it in four days (December 7 to 10, 2026, 106 commits), deploying it from one `render.yaml`, and writing down every place Render made me squint. The short verdict: **Workflows is the right shape for "act now, judge later" apps**, and the rough edges are all fixable with a line of docs or a small SDK change. I logged 13 of them in the [friction log](./friction-log.md), and the best ones are [below](#friction-log-highlights).

<Screenshot name="practice-typed" caption="Practice: answer and move on while grades land out of order" />

## What you'll build

If you click **Deploy to Render** in the [README](https://github.com/taylorhayduk/dimelo#readme), you get four services and an environment group, on free plans wherever Render has one, with zero AI keys:

| Service | Render type | What it does |
| --- | --- | --- |
| `dimelo-web` | Web Service (Node) | Pages, API and auth. Saves each answer and starts a workflow run. |
| `dimelo-workflows` | Workflow | The `gradeAnswer` flow (transcribe → grade → record) and the `generateCards` task. |
| `dimelo-db` | Render Postgres | Attempts, the append-only ledger of facts, rounds, cards and AI spend. |
| `dimelo-docs` | Static Site | This site, built with VitePress from the repo's `docs/` folder. |
| `dimelo-ai` | Environment group | Provider, budget and fake-grader settings. No secrets. |

The only value you type in is a Render API key, so the web service can start workflow runs. (Why that's the one manual step is [friction #8](#friction-log-highlights), and it's the one I'd most like Render to fix.)

<Screenshot name="blueprint-sync" caption="Blueprint sync creating every service" />

## The architecture, by following one answer

Architecture diagrams are easier to read once you've watched one request walk through them, so here's one.

```mermaid
flowchart LR
  B[Browser] -- "1. answer (audio or text)" --> W[dimelo-web<br/>Express]
  W -- "2. save attempt" --> DB[(dimelo-db<br/>Postgres)]
  W -- "3. startFlow(attemptId)" --> WF
  subgraph WF[dimelo-workflows]
    direction TB
    T[transcribe] --> G[grade] --> R[record facts]
  end
  WF -- "4. read clip, append facts<br/>(private network)" --> DB
  B -- "5. poll pending attempts" --> W
```

**1. You answer.** You hold the space bar, say *la casa*, and let go. The browser has kept the mic open the whole time and starts a fresh `MediaRecorder` per card, so letting go closes exactly one clip. The clip uploads in the background. The next card is already showing.

**2. The web service saves an attempt.** `POST /api/attempts` writes a row: the clip, what the card was checking (`es:vocab:casa:noun`), and how long you took to start talking. Nothing has been graded yet.

**3. It starts a flow with an ID, not the audio.** The web service calls the SDK's `startFlow` with the attempt ID and nothing else, and uses that ID as the idempotency key. Then it returns. Total time the learner waits for AI: zero.

Two reasons for ID-only. Workflow arguments are capped at 4 MB, and a long recording would eventually hit that. And run arguments live in run history, which is not where anybody's voice belongs.

**4. The flow does the slow parts.** `gradeAnswer` has three steps:

- **transcribe** reads the clip from Postgres and writes down exactly what you said, mistakes included. Retries with backoff.
- **grade** compares the transcript with the card and returns one verdict per item, plus a one-line explanation in plain English. Retries with backoff.
- **record** appends the facts to the ledger and marks the attempt graded, in one transaction. Only a pending attempt can move to graded, so a replay can't write anything twice.

Because each step's result is persisted, a failure in `record` doesn't re-pay for the transcription that already succeeded.

**5. The page notices.** While anything is pending, the practice page polls every 1.5 seconds and feeds each new grade into a small reducer. A miss becomes a correction card that slides in right after the one you're on, and the word comes back three cards later for a second try from memory.

I shipped polling rather than streaming run events over SSE. The SDK does have `taskRunEvents` for that, and it's the obvious upgrade, but polling one indexed table every 1.5 seconds was boring, worked on day one, and made the out-of-order demo just as good.

<Screenshot name="workflow-runs-out-of-order" caption="Five gradeAnswer runs finishing out of order in the dashboard" />
<Screenshot name="flow-steps" caption="One gradeAnswer run: transcribe, grade, record" />

## Six decisions that shaped it

### 1. The database holds facts, and only facts

Every graded answer becomes one row per (attempt, item, skill) in a table called `facts`. It's append-only, and not by politeness: a trigger refuses `UPDATE` and `TRUNCATE`, and `DELETE` only works inside a transaction that opts in with `SET LOCAL dimelo.allow_ledger_delete = 'on'`. Exactly one code path does that, the "reset my ledger" button.

Everything else is computed. "What should you study next?" is a pure function, `schedule(corpus, facts, now)`, with no clock, no randomness and no I/O. Give it the same facts and it returns the same deck and the same reason for every card. That's what makes the "why this card?" line under each prompt honest: it's the actual reason the scheduler picked it, not a story told afterwards.

The corpus itself (8,000 Spanish lemmas and 240 grammar points, A1 to C1) lives in the repo as versioned JSON, not in Postgres. Fixing a gloss is a code review of a JSON diff, not a data migration. The database only stores what people did.

### 2. Zero keys is a feature, not a fallback

A one-click template that asks for three API keys isn't one click. So the default AI provider is `fake`: it simulates a B1 learner, drops a few words from harder answers, and takes a random 0.8 to 4 seconds per answer. That random delay is doing real work. It's why five quick answers come back out of order on a fresh fork with no keys at all.

The same attempt always gets the same fake transcript, so replays are deterministic, and every test runs with the fake, real Postgres, and outbound `fetch` blocked. The test suite can't spend a cent even if it tries.

### 3. Transcribe blind, then grade from text

Speech models like to tidy up. Ask one to transcribe *la problema* and there's a decent chance it hears *el problema*, which is lovely for meeting notes and useless for a grammar trainer. A model that hears the clip *and* knows the expected answer is even worse: it tends to hear the expected answer.

So the real provider splits the job. The transcriber never sees the card (a test fails if the answer key ever leaks into that request). A cheap text model then grades the transcript against the card as strict JSON, one verdict per item. A reply that skips an item is refused, because a missing fact is not a correct fact.

Every option I priced came in well under a cent per answer, so cost wasn't the decision. Honesty of the transcript was. Every paid call also checks a daily budget (`AI_DAILY_BUDGET_USD`, $1 by default) in Postgres before it runs.

### 4. Writing cards without making anyone wait

Practice rounds start instantly with single-word cards built straight from corpus data. Meanwhile the web service starts the `generateCards` task to write phrases and sentences, and those join the end of the queue when the task finishes. If it hasn't finished in 30 seconds, more word cards fill the gap.

Whatever writes a card, a validator has the last word: every target item must actually be tested, and every expected form must appear in the answer. A model that writes *mi hogar* for a card meant to test *casa* gets quietly replaced by a plain word card, so it can't put a wrong fact in the ledger.

### 5. One Blueprint, free by default

`render.yaml` declares everything. A few choices worth stealing:

- **Migrations run in the start command** (`npm run db:migrate && npm start -w @dimelo/web`), because `preDeployCommand` isn't available on free web services. They take a Postgres advisory lock, so two instances can't race.
- **`buildFilter` per service**, so a docs change doesn't redeploy the workflow, and a workflow change doesn't rebuild the docs.
- **No `AI_PROVIDER` in the file.** A value declared in `render.yaml` wins on every sync, so if I'd set `AI_PROVIDER: fake` there, anyone who switched to real grading in the dashboard would be flipped back to the fake on their next push. The code defaults to fake instead, and the dashboard owns the override.

### 6. Workflows reach Postgres over the private network

The brief flagged this as an open question. Both services take the database's internal connection string, and all three resources sit in `oregon`. The Workflows docs say same-region runs reach private services, and the repo has a `dbPing` task whose whole job is to prove it on a real deploy by opening a connection over the internal URL.

<Screenshot name="dbping-private-network" caption="dbPing: a workflow run reaching Postgres over the internal URL" />

## What broke

Clean success stories are less useful than this list, so here's what actually went wrong, roughly in the order it hurt.

**"This model is no longer available to new users."** My first live grading run failed every answer at the transcribe step with an HTTP 404 from Gemini. The cheapest model on Google's pricing page wasn't available to new API keys. The fix was one default. The better lesson was that the adapter passed Google's error text straight through to the attempt and the workflow log, so diagnosing it took one glance at a failed run. And because audio is saved and every run is an event, those answers weren't lost: a **Grade them again** button now starts a fresh run for each failed attempt, with `<attempt id>:again<n>` as the idempotency key.

**An unquoted colon took down the first deploy.** The first Blueprint sync failed on the docs site with `incomplete explicit mapping pair`. I'd edited a feature blurb in the VitePress frontmatter and left a `: ` in the middle of a YAML value. That one was entirely mine. Render's build log pointed at the exact line and column, which I appreciated more than I'd like to admit.

**`sh: render: command not found`.** Local workflow development needs the Render CLI, version 2.35.0 or later. Nothing on the path from `npm install @renderinc/sdk` told me that. Now `npm run dev:workflows` checks first and prints the right install command for your OS.

**The local task server runs tasks, not flows.** So `render workflows dev` can't run `gradeAnswer`. The flow body is a plain function, so locally a `gradeAnswerLocal` task runs the same three steps through a tiny inline context with the same retries. On Render, the real flow runs.

**"role dimelo does not exist."** My laptop already ran a Postgres on 5432. Docker happily published the container on the same port, the host server answered first, and the error looked like auth. The dev database now lives on port 54329, and a small diagnoser explains the "wrong server" errors with the `lsof` command that shows who owns the port. Not Render's fault, but it'll bite anyone who forks this, so it's fixed in the template.

<Screenshot name="first-green-deploy" caption="The first green deploy, one colon later" />

## Friction log highlights

The [friction log](./friction-log.md) is written like an alpha-test report: steps to reproduce, expected, actual, suggested fix, and how sure I am. These are the five I'd raise first.

| # | What happened | Suggested fix |
| --- | --- | --- |
| [8](./friction-log.md#_8-a-blueprint-can-t-wire-its-own-web-service-to-its-own-workflow-without-a-user-made-api-key) | A Blueprint can't hand its own web service a credential for its own workflow. Every Workflows template needs a hand-made, account-wide API key, which breaks "one click". | A `fromService` reference that issues a run-only token scoped to one workflow. |
| [7](./friction-log.md#_7-the-local-task-server-can-t-run-flows-and-the-sdk-readme-doesn-t-say-so) | The local server can't run flows, and the SDK README documents flows next to `render workflows dev` without saying so. With no preview environments either, a flow's first real run is on Render. | One line in the README now. Run flow steps inline locally, without durability, later. |
| [4](./friction-log.md#_4-no-guidance-or-test-context-for-unit-testing-workflow-tasks) | No docs or helpers for unit testing tasks. The SDK's own types say tasks are tested "against a context you supply", but none is exported. | Export `createTestTaskContext()` / `createTestFlowContext()` and add a testing page. I wrote both in about 60 lines. |
| [12](./friction-log.md#_12-a-value-declared-in-render-yaml-silently-overrides-the-dashboard-on-the-next-sync-env-groups-included) | A value in `render.yaml` silently overwrites a dashboard edit on the next sync, so "default here, override in the dashboard" doesn't work. | Mark Blueprint-managed variables in the dashboard and list reverted values in the sync summary. |
| [6](./friction-log.md#_6-the-cli-docs-don-t-say-workflows-local-dev-needs-cli-2-35-0-or-how-to-check-your-version) | Local dev needs CLI 2.35.0+, but the SDK README doesn't mention the CLI and the CLI page doesn't mention the version. | A one-line prerequisite in the README, and an upgrade hint from `render workflows dev` itself. |

A pattern worth naming: several of these (#3, #6, #10) hit coding agents harder than people. Agents work from older examples, in sandboxes that often can't download GitHub release binaries, and they copy commands literally. I built Dímelo with a coding agent in the loop, so I saw that first-hand: when the docs, the SDK README and the agent's training disagree, the agent picks one confidently. Docs that are consistent across all three are now a DX feature, not a nicety.

## Building with an agent

I wrote the brief, made the product calls, and tested on my own machine; a coding agent did a lot of the typing. A few things made that work well, and they're the same things that make a template good for humans:

- **"Verify, don't guess" as a standing rule.** Before any Workflows code, read the current docs and the published SDK itself (`@renderinc/sdk@1.14.0`, unpacked from npm). Most of the friction log came from that habit.
- **A build log written as we went.** [The build log](./journey.md) records what we tried, what broke and why we changed course, including the course corrections ("the results list felt clunky, so it's correction cards now").
- **An `llms.txt`** at the repo root, so the next agent to open this repo doesn't have to rediscover the map.

## What I'd do next

- **Stream run events instead of polling.** The SDK's `taskRunEvents` stream is the right feed for the browser.
- **A nightly cron for `generateCards`.** Workflows has no built-in schedule, so a Cron Job would build tomorrow's deck overnight. Cut for the deadline; nothing depends on it, since cards are written on demand.
- **The full "Why this card?" view.** Today each card shows one plain line from the scheduler's reason. The fold state behind it (attempts, streak, interval, recurring mistakes) is already computed, and deserves its own panel.
- **A scoped run token**, the day Render ships one, to remove the template's only manual step.

## Try it

1. Click **Deploy to Render** in the [README](https://github.com/taylorhayduk/dimelo#readme). Expected: Render asks for `RENDER_API_KEY`, then creates four services and an environment group.
2. Open the `dimelo-web` URL, sign up, and run the placement. Expected: grades appear within a few seconds, with no AI keys set.
3. Answer five practice cards as fast as you can, with the dashboard open on `dimelo-workflows`. Expected: five `gradeAnswer` runs, each with three steps, finishing in a different order than you started them.

Then read the [friction log](./friction-log.md). It's the part I'm proudest of.

---

*How this piece is written: see the [style guide](./style-guide.md). Full architecture reference: the "How Dímelo works" page in the running app at `/architecture.html`.*
