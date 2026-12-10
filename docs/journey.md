# Build log

A running log of what was built, why, what broke, and how it got fixed. Newest entries at the bottom.

## 2026-12-07: Scaffold, schema, local workflows

**Goal for the day:** a monorepo that runs entirely on a laptop: an Express web service, a Render Workflows service under the local dev server, and Postgres, with the vocab schema in place. Grammar and mistakes are deliberately out of scope for now.

### Layout

An npm-workspaces monorepo, following Render's [monorepo guide](https://render.com/docs/monorepo-support): each deployable app gets its own directory, so each Render service can set `rootDir` and `buildFilter` and only redeploy when its own files change.

```
apps/web         Express 5 + Better Auth (Render web service)
apps/workflows   Render Workflows tasks (Render workflow service)
apps/site        This write-up, built with VitePress (Render static site)
packages/db      Schema (plain SQL migrations), seed, shared Postgres helpers
docs/            Markdown that the site renders
```

### Verify, don't guess

Before writing workflow code I read the current Workflows docs and the published SDK itself (`@renderinc/sdk@1.14.0`, unpacked from npm). What I confirmed:

- Tasks: `import { task, type TaskContext } from "@renderinc/sdk/workflows"`. `task(options, fn)` returns `{ name, func }`, and every task takes `TaskContext` first.
- Retries: `retry: { maxRetries, waitDurationMs, backoffScaling }`. Timeouts: `timeoutSeconds`, 30 to 86400.
- Durable flows (`flow()` with `ctx.step`) exist in this SDK version. They're the natural fit for the later transcribe, grade, append pipeline.
- Starting runs from another service: `new Render().workflows.startTask("<workflow-slug>/<task>", [args])`, which returns a run with `taskRunId`. `taskRunEvents([...ids])` streams run events over SSE, which is what will feed results to the browser later.
- Local dev: `render workflows dev -- <start command>` serves tasks on `localhost:8120`. Clients opt in with `RENDER_USE_LOCAL_DEV=true`.
- The task server auto-starts when `RENDER_SDK_SOCKET_PATH` is set, so the entry file just imports the tasks.

### Schema: an append-only ledger

`vocab_facts` holds one row per time a user used a word, correct or not, referencing `"user"(id)`. It's enforced append-only in the database, not just by convention: a trigger refuses `UPDATE` and `TRUNCATE`, and `DELETE` works only inside a transaction that opts in with `SET LOCAL dimelo.allow_ledger_delete = 'on'`. That opt-in is used by exactly one code path, "reset my ledger".

Migrations are plain SQL files applied in order under a Postgres advisory lock, so two deploys can't race. No ORM: the schema is short and the SQL is the documentation.

### Auth: Better Auth, in our own Postgres

The brief was "as lazy as possible." Hosted auth (Clerk, Supabase Auth) is quick to wire up, but it needs an account and API keys, which breaks the one-click template promise: a fresh fork has to deploy with zero keys. Better Auth runs as a library inside the Express app and stores users and sessions in the same Postgres, so it costs nothing and needs only a generated secret, which a Blueprint can create with `generateValue: true`.

It worked first try against a hand-written schema (the Better Auth CLI wouldn't install, see below): sign up, session cookie, `GET /api/me`.

### What broke

- **`npm i -D @better-auth/cli` crashed npm** with `Cannot read properties of null (reading 'edgesOut')`. I wrote the four Better Auth tables by hand from its documented core schema instead, and confirmed sign-up and sessions work against them. Not a Render issue.
- **The Render CLI couldn't be installed in my sandboxed build environment.** It ships through GitHub release assets and Homebrew, and that environment can't reach either. Everything up to the SDK call is verified there. `render workflows dev` itself had to be run on a laptop (done the next day, see below). Logged in the friction log because coding agents often run in exactly this kind of sandbox.
- **With the local workflow server down, the SDK throws a bare `TypeError: fetch failed`.** The web service now catches that and returns a 503 that says which URL it tried and the command to start the server.

<Screenshot name="local-dev-three-terminals" caption="Local dev: Postgres, the web service, and render workflows dev side by side" />

<Screenshot name="local-workflow-run" caption="A recordFacts run in the local workflow server" />

### The vocab corpus, without spending tokens

The first seed was a hand-typed placeholder. For the real corpus I wanted three things: free to regenerate, reproducible, and reviewable as a diff. That ruled out "ask an LLM for 150 words."

Instead, `packages/corpus` builds it from open data: lemmatized subtitle frequencies (spoken Spanish, which suits a speaking trainer) and English Wiktionary glosses, both from [doozan/spanish_data](https://github.com/doozan/spanish_data), pinned to a commit and checked by SHA-256. A small pure function filters to nouns, verbs, adjectives and adverbs, picks the first current sense, and scores priority from log frequency. Where Wiktionary's first sense isn't the everyday one (`deber` comes out as "to owe"), a committed `curation.json` overrides it, with a reason per entry. There are 18 of those for 150 words.

`npm run corpus:check` rebuilds and fails if the committed JSON drifts, so the data and the code that made it can't disagree. The data is CC BY-SA, credited in `packages/corpus/NOTICE.md`.

What tripped me up:

- **Wiktionary prose leaks into glosses.** `ir` came out as "to go, can sometimes be translated with to come" and `venir` as a section heading. The parser now skips heading senses, inline `[+con]` grammar notes and usage-note fragments, with a unit test for each case.
- **Gendered pairs share a lemma.** The frequency data counts `madre` under `padre`, which would let "madre" pass as an answer to "father". Noun forms that start differently from the lemma are dropped.
- **`ser` and `estar` are both "to be".** The generator flags any items that share an English prompt in `ambiguousWith`; for this pair, an override gives the card the distinction, matching what the placeholder did by hand.

## 2026-12-07: Isolated tests for every service

The goal: test each service fully and on its own, with zero API keys and zero tokens, so a fresh fork can run `npm test` and trust it.

**Choices.** Vitest, because it runs TypeScript ESM with no build step and has first-class multi-project runs: one root config lists every app, and each app keeps its own config so `npm run test:web` runs it alone. For Postgres I wanted the real thing, not mocks, because the interesting rules (the append-only ledger triggers) live in the database. A global setup starts one disposable Postgres per run (Testcontainers, or any server in `TEST_DATABASE_URL`), migrates and seeds a template database once, and each test file clones its own copy with `CREATE DATABASE … TEMPLATE`. That takes milliseconds, so files run in parallel with no shared state.

**Workflows without Render.** The SDK's `task()` returns `{ name, func }`, and a doc comment in its types says `func` is how tasks are meant to be unit tested, but the SDK ships no test context and the docs don't mention testing (friction log #4). So the repo has a tiny fake `TaskContext` and `FlowContext` in `packages/testkit`. Flows matter most here: `render workflows dev` doesn't run flows at all, so the fake context is the only local way to exercise `gradeAnswer` once it exists.

**Auth and tokens.** The web routes moved into a `createApp()` factory that takes its collaborators, so tests swap in a header-based fake user and a recording `startTask`. One test still runs real Better Auth end to end, since it lives in our own Postgres and costs nothing. Every test process forces the fake AI provider, deletes provider keys, and blocks `fetch` to anything but localhost.

**What broke.** The first web test run failed on import: `new Render()` throws without `RENDER_API_KEY` (friction log #5). The client is now created on first use. And dropping a test database with `WITH (FORCE)` killed the workflow task's still-open pool, which surfaced as an unhandled error, so tasks gained a `closeDb()`.

Result: 33 tests across four projects, about two seconds against a running Postgres.

<Screenshot name="tests-green" caption="npm test: every project green, no API keys set" />

## 2026-12-08: First run on a real laptop: "role dimelo does not exist"

The first `npm run db:setup` on my Mac failed straight away:

```
✔ Container dimelo-postgres-1  Healthy
> tsx --env-file-if-exists=../../.env src/migrate.ts
role "dimelo" does not exist
```

The container was fresh and healthy, and the `dimelo` role is created by the image's `POSTGRES_USER`, so the error made no sense until I looked at who answered. The laptop already runs its own Postgres on 5432. Docker published the container on `0.0.0.0:5432` without complaint, the host server answered on `localhost:5432` first, and that server has never heard of `dimelo`. Every tutorial that maps `5432:5432` has this trap, and the error points at auth, not at the port.

I reproduced it in the sandbox by starting a second Postgres on 5432, then fixed it two ways:

- **Avoid the clash.** Compose now publishes the dev database on host port `54329` (`DIMELO_PG_PORT` overrides it), and `.env.example`, `test:compose` and the docs use that port. Inside Docker it's still 5432, and on Render none of this applies, since `DATABASE_URL` comes from the Blueprint.
- **Explain it when it happens anyway.** `packages/db/src/diagnose.ts` recognizes the "wrong server" errors (unknown role, bad password, missing database) on a local URL and prints what's going on, with the `lsof` command that shows who owns the port. Connection refused gets its own hint: run `npm run db:up`, and check the port matches.

```
Postgres at localhost:5432 rejected us: role "dimelo" does not exist

That server is probably not Dímelo's Docker Postgres. Another Postgres (Homebrew,
Postgres.app, an old container) is likely listening on the same port and answering first.

  Check what's listening:  lsof -nP -iTCP:5432 -sTCP:LISTEN
```

Not a Render issue, so it stays out of the friction log.

## 2026-12-08: The corpus moves out of Postgres

Until today the corpus was a `vocab_items` table, filled by a seed script, with `vocab_facts.vocab_item_id` as a foreign key into it. That followed the original brief ("load it into Postgres"), but it put two different kinds of data in one place: the corpus is authored content that changes only when the repo changes, and facts are things users did. I decided the database should hold only the facts.

**What changed**

- `vocab_items`, its migration and the seed script are gone. The corpus is versioned JSON in `packages/corpus`, loaded in code with `import { vocab, isVocabItemId } from "@dimelo/corpus"`.
- `vocab_facts.vocab_item_id` is now plain text holding a corpus id (`vocab:casa:noun`), with no foreign key. Postgres still refuses an empty id and an unknown user, and the append-only triggers are unchanged.
- The id is validated in code, in both places that can write: `POST /api/facts` returns a 400 for an unknown id, and the `recordVocabFact` task checks again, because a task can be started from anywhere, not just from the web service. The task returns `{ recorded: false, reason }` instead of throwing. A throw would be retried three times, and retrying can't fix a bad id.
- `npm run db:setup` is now just "start Postgres, migrate". There's no seed step to forget, and no chance of the database and the repo disagreeing about what the corpus is.

**Why it's better for this app**

- The fold that computes "study next" reads the facts from Postgres and the corpus from memory. It never needs a join, so nothing is lost.
- Changing a gloss is a code review of a JSON diff, deployed like any other change, not a data migration.
- A fresh fork has one fewer moving part: the Blueprint only migrates.

**The trade-off.** Without a foreign key, the database can't stop a fact pointing at an id that later leaves the corpus. That's acceptable here: facts are history, and the fold just skips ids it doesn't know.

I edited migration `002` in place and deleted `003` instead of adding a "drop table" migration, because nothing has been deployed yet and a fresh fork shouldn't create a table only to drop it. An existing local database needs a reset: `docker compose down -v && npm run db:setup`.

## 2026-12-08: `render: command not found`

The next step on my Mac, `npm run dev:workflows`, failed with `sh: render: command not found`. Fair enough: I'd never installed the Render CLI on this machine. But nothing on the path I'd followed (the npm SDK, its README, the start of the Workflows local-dev docs) made it obvious that local workflow dev needs a separate binary, or that it has to be 2.35.0 or newer. That's friction log #6.

Fixes: the README and tutorial step 1 now list the CLI as a prerequisite, with the install command for each OS from the CLI docs (`brew install render` on macOS). `npm run dev:workflows` now runs `scripts/check-render-cli.mjs` first. That script prints those install steps if `render` is missing, or an upgrade command if the version is older than 2.35.0, instead of a bare shell error.

## 2026-12-08: One ledger for any language

Taylor wanted the trainer to stay language-specific but work for any language. The design note in [`ledger-design.md`](ledger-design.md) compared five schemas, and the flat-fact one won: one row per (attempt, item, skill), with every topic-specific idea pushed into the corpus.

**What changed**

- `vocab_facts` became `facts`. New columns: `attempt_id` (now required), `corpus`, `skill`, `score` (optional partial credit), `error_tags`, `corpus_version` and `grader`. `vocab_item_id` became `item_id`. The append-only triggers are the same.
- Corpora are folders. Spanish moved to `packages/corpus/data/es/`, with a new `corpus.json` manifest that declares its kinds, skills (`recall`, `form`, `agreement`, `choice`, `pronunciation`) and error categories. Ids now start with the corpus: `es:vocab:casa:noun`.
- `validateFact()` in `@dimelo/corpus` checks the item id, the skill and every error tag against the manifest. Both write paths call it: `POST /api/facts` and the workflow task, now called `recordFacts`, which takes all of an attempt's facts and writes them in one statement.
- Postgres only checks shape: `corpus` must match the item id's prefix, `score` must be between 0 and 1, and the user must exist. There's no `CHECK` on `skill`, because each corpus declares its own skills.

**Two rules for the grader,** decided now so the fake grader and the real one agree: if the user says a different word entirely, write `recall ✗` for the word that was expected, tagged `es:lexical:...`. And a missing fact is not a correct fact: if the transcript can't show a skill (tones in Mandarin, say), the grader writes nothing for it.

As before, I edited migration `002` in place rather than stacking a rename on top, since nothing is deployed. A local database needs `docker compose down -v && npm run db:setup`.

## 2026-12-08: Local Workflows verified on a laptop

With the CLI installed, `npm run dev:workflows` came up on my Mac and the web service's runs executed locally against the Docker Postgres. The dev server logs each run as it happens:

```
Task running: trn-dcbl3qhlblp440ds1b10 (recordVocabFact) input=[{"userId":"Fme9…","vocabItemId":"vocab.casa","correct":true,"source":"typed"}]
Task Failed:  trn-dcbl3qhlblp440ds1b10 (recordVocabFact) … violates foreign key constraint "vocab_facts_vocab_item_id_fkey" duration=6.7s
```

That run failed, and it was the right kind of failure: my Mac still had a copy from before the corpus left Postgres, with old ids (`vocab.casa`) and the old foreign key. Two useful things came out of it anyway:

- **The whole local loop works:** web service → SDK in local dev mode → `render workflows dev` → task process → Postgres. Tutorial step 1 is marked done.
- **It shows why bad input shouldn't throw.** That run took 6.7 seconds to fail because the database error was thrown, so the task's retry policy ran it again with backoff, and retrying could never fix a bad id. The current `recordFacts` task validates against the corpus first and returns `{ recorded: false, reason }` without retrying.

<Screenshot name="local-dev-verified" caption="render workflows dev logging runs started from the web service" />

### The corpus grows to C1, and stops being Spanish-only

Taylor's next ask was "the entire language up to C1", for any language. The generator now reads a per-language manifest (`data/<id>/corpus.json`: pinned sources, which adapter, CEFR bands) and runs the same pure build for every language. Spanish went from 150 words to 8,000 lemmas, A1 through C1, still with zero LLM tokens.

There's no open CEFR-graded Spanish word list we can ship, so levels come from frequency bands, sized from published vocabulary-per-level estimates. That's honest about being approximate: subtitle frequency puts `víctima` in A1.

A second adapter reads kaikki.org's Wiktextract dumps, which cover every Wiktionary language in one format, and folds subtitle word forms into lemmas through Wiktionary's own form-of links. It carries pinyin, vowelled Arabic and Arabic roots, and is unit-tested on Mandarin and Arabic fixtures. I didn't build real Mandarin or Arabic corpora yet: kaikki.org is blocked from my sandboxed build environment (another friction-log entry for agents in sandboxes), and Taylor chose Spanish only for now.

Scaling up exposed new noise: English loanwords from subtitles (`house`, `baby`), slang Wiktionary doesn't tag, and fixed phrases (`embargo` is almost always `sin embargo`). Those are 15 more `curation.json` entries, each with a reason.

### Grammar, written by hand

No open, license-clean grammar inventory exists for Spanish, so the 240 grammar points (A1 to C1) are written in our own words, with the Instituto Cervantes *Plan Curricular* as the reference for scope and level. Taylor chose to have them written in this chat rather than pay for an API batch. They went in one level per commit, each item with a one-line rule, an example, prerequisites, skills and grader error tags, and a data test refuses any item whose prerequisite is unknown or sits at a later level. The corpus README has the coverage table against the curriculum's sections.

## 2026-12-08: The practice session and the card scheduler

Taylor's sketch for a session: an English prompt, say the Spanish, move straight on; a "whoops, you missed that" when a grade lands; a review at the end. The scheduler should test the most-needed unknown things first, and fill in the unseen part of the word map fast, probing by frequency so the map fills "like swiss cheese".

### The session: misses come back in the same session

We kept the shape and changed one thing. A miss doesn't wait for the end: when its grade lands, a short notice shows the right answer, and the item comes back **three cards later** for one retry. Getting a word right a few minutes after seeing the answer is what makes it stick; a list of misses at the end mostly gets skimmed. So the end-of-session review stays short: what's still wrong after its retry, what you recovered, and what the probes found ("6 words you already knew, 4 new ones to learn").

Two smaller choices:

- **"I don't know" is a button.** Most probes early on are words you've never met. Saying so is an instant miss, no transcription or grading, and it makes filling the map much faster.
- **Late grades are fine.** If a miss lands after the last card, it goes to the review instead of the queue, and the review updates live as grades arrive. That's the demo moment: results landing out of order after you've stopped talking.

The session is a pure reducer (`packages/fold/src/session.ts`): `startSession(cards)`, then `answered`, `skipped` and `graded` events in any order. Duplicate or late redeliveries of a grade are ignored.

### The scheduler: four kinds of card, one pure function

`schedule(corpus, facts, now)` in `packages/fold/src/schedule.ts` returns a deck and the reason for every card. No clock, no randomness, no I/O, so any deck can be rebuilt from the ledger, and facts after `now` are ignored.

| Kind | What | Order |
|---|---|---|
| review | seen, last answer right, now due | most overdue relative to its interval, frequent words first |
| learn | seen, last answer wrong | most frequent first (grammar by level), recurring mistakes boosted |
| probe | never-seen vocab | swiss-cheese probing, below |
| grammar | untried point whose prerequisites you know | curriculum order, recurring mistakes first |

The mix shifts as the map fills: probes take 60% of an empty deck and taper to 20% by 400 words seen. Reviews are capped at half the deck, so a backlog never crowds out new material. Slots one kind can't use pass to the next.

**Spacing** (`spacing.ts`) is a per-item left fold, as the ledger design planned. One event per (attempt, item), right only if every skill was. Right on first sight means you knew it: one check in 4 days. A miss is due again at once. After that, 1 day, 3 days, then interval × ease (SM-2 style, ease drops on each miss). Reviewing early earns nothing extra.

**Grammar gating** uses the word-map thread's mastery fold: a prerequisite counts once it's at "active" or better. Recurring error tags (two or more in the last 60 answers) boost both the items that carried them and the grammar points that list them, so repeated gender slips pull the gender points forward.

### Swiss-cheese probing

Frequency ranks are split into geometric bands (1-64, 65-128, ... 4,097-8,000), because the chance of knowing a word falls roughly in a straight line with the log of its rank. Each band gets a value: the share still unseen × p(1−p) + a small floor, where p is the chance you know a word there. That p comes from the vocab estimate's own curve (`latentEstimate` in `estimate.ts`, see the next entry), so probing and the estimate always agree.

p(1−p) is the useful part. A band you clearly know (p near 1) teaches us nothing new, and nor does a band far past your level (p near 0). The boundary, where p is near ½, is where one answer moves the estimate most, so it gets most of the probes. The floor keeps every band in play eventually.

Bands are picked greedily, each pick lowering that band's value for the rest of the deck so probes spread out. Inside a band the pick **bisects**: the unseen word in the middle of the longest run of unseen ranks. An empty band's first probe is its middle word, the next ones land in the middle of each half, and so on. Over sessions the map fills evenly instead of top-down.

A test simulates a learner who knows every word up to rank 300 and nothing past it, for 15 days of 20-card decks. The band containing rank 300 gets the most probes, the top band (all known) under 10%, and the band past 512 still gets sampled.

### Wiring

- Every corpus item now has a plain prompt and answer (`cardPrompt` in `@dimelo/corpus`): a word's first English gloss, or a grammar point's first example. No LLM. A part-of-speech hint appears only when two words share an English gloss; gender never does, because getting it right is part of the answer.
- `GET /api/deck` computes the deck in the web service. It's a pure function of facts and time, so starting a session never waits on a workflow run.
- The `generateCards` workflow task runs the same function, for the nightly cron, and later for model-written prompts. Nothing is stored: the deck replays from the ledger.

Still to do: the practice page that drives the session reducer with real recordings, and the `gradeAnswer` flow feeding it grades.

## 2026-12-08: A better best fit for "how many words do you know"

Taylor asked for a better "best fit" behind the vocab estimate: one that sees every tested word at every level, and a chart of the guess that shows missed words too.

### What was wrong with the old one

The previous estimator (500-word bands pulled toward a logistic curve) saw one bit per word: "active or better", or not. That throws away most of what the ledger knows. A word answered right five times and a word guessed right once both read as known. A word you know but fumbled once drops two levels and reads as unknown. So the estimate ran **low**, by 100 to 600 words in simulation, and its 90% interval caught the truth only about 73% of the time.

### The candidates

All five were run on simulated learners whose true vocabulary we know (`packages/fold/scripts/compare-estimators.ts`). Five learner shapes (a smooth S, a steep one, the demo's B1 learner, a cognate plateau, a sharp cliff), 60 to 1,000 tested words, the trainer's common-words-first sampling and uniform sampling, a typical, a strict and a lenient grader, and a run where every word was answered only once. 60 learners per scenario.

| Method | What it is | Mean error | Mean bias | 90% interval covers truth |
|---|---|---|---|---|
| Bands (VST-style) | known share per 500-word band × band size, the way paper vocabulary-size tests score | 289 | 199 | 60% |
| Isotonic | monotone (never rises with rank) step fit, by pool-adjacent-violators | 279 | 200 | n/a |
| Anchored (old default) | bands pulled toward a logistic curve | 275 | 168 | 73% |
| Level-weighted | logistic fit with each word counted by its level (seen 0.05 … mastered 1) | 276 | 211 | n/a |
| **Latent (new default)** | each word known or not (hidden); answers are noisy evidence; logistic curve over log rank | **248** | **58** | **84%** |

Errors are in words, averaged over all 26 scenarios. Bias is the average of each scenario's mean signed error, in absolute value.

LexTALE-style tests (yes/no checklists with fake words to catch guessing) don't apply here: we grade real answers, so there's nothing to catch. The latent model does the same job (correcting for lucky guesses) from the answers themselves. A hierarchical Bayes model per band would be close to what the anchored method already approximates, so it wasn't worth building separately.

### How the new one works

`latentEstimate` uses the slip/guess model from cognitive-diagnosis testing (DINA). Each word is either known or not, and we never see which. A known word is answered right with probability 1 − slip, an unknown one with probability guess. Whether you know a word follows a logistic curve in log rank, as before. It's fit by EM:

1. For each tested word, compute P(known | its answers, its rank). Five right answers on a common word: about 1. One right answer on a rare word: high, but less sure, since that could be a lucky guess. Two misses: low.
2. Refit the curve to those soft labels, and re-estimate slip and guess from the answers weighted by them. Beta priors (each worth about 40 answers) keep a handful of answers from deciding "every miss was a slip".

The estimate is P(known) summed over tested words plus the curve summed over the untested ones. The interval combines the coin-flip spread of every word with the curve's own uncertainty.

What it fixes is mostly bias. The single-answer runs show it best: a demo-like learner where each word got one answer was overestimated by about 380 words by every binary method and by 35 by this one. On a sharp cliff, the binary methods were 560 to 620 words off and this one 219.

Where it's still weak: shapes a logistic can't draw (the cliff learner is overestimated by about 160 words), and a very lenient grader (40% lucky guesses) on a cognate-heavy learner. Two things tried and dropped:

- A floor on the curve, for rare cognates you know anyway. It found the floor but didn't improve any number, so the simpler curve stayed.
- Holding slip and guess fixed. It's worse when the grader is unusually strict or lenient (error 256 against 248, bias doubled). Learning them has one odd side effect: extra misses on words you otherwise get right raise the slip rate, which makes misses elsewhere slightly less damning. It's documented on the option.

Swiss-cheese probing now uses the same curve, so the scheduler and the estimate still agree. One scheduler test's tolerance moved from 0.05 to 0.06. The model treats a right answer as strong but not certain evidence, so the band just inside the boundary is thinned a day or two later.

### The chart

The progress page's chart is now the fit itself. P(known) by rank on a square-root axis, with the fitted curve and its 90% band, and dots for the share known among tested words in each rank range. Every tested word is a tick: above the plot if its answers say you know it (shaded by mastery level), and below in orange if you missed it or don't know it yet. Totals of known and missed words sit above the chart, along with the slip and guess rates the model learned. Hover shows the word at that rank, the fitted chance, and the range's tested, known and missed counts. A table view lists the same numbers.

The demo learner's estimate moved from about 2,900 to about 3,200 words, from B1 to B2. The simulated learner it's drawn from truly knows about 3,380.

<Screenshot name="progress-best-fit" caption="Progress: the fitted curve with known words above and missed words below" />

## 2026-12-08: Sign in, then a placement that grades in the background

The app now has a front door. `/` sends you to `/login` if you're signed out, to the placement at `/welcome` if you have no facts and no answers yet, and to `/progress` otherwise. Login is Better Auth's email and password, the same as before, with a real page instead of the dev harness (which moved to `/dev`).

<Screenshot name="login" caption="The login page" />

**The placement.** You rate yourself from A1 to C2, each with one plain sentence about what that level can do. Then you get up to 25 English sentences, one per screen, with nothing else on it: the sentence, a Next button, a recording light, and a small "I've reached my limit" link. The sentences tell one short story (a day in a new city) and each is a little harder than the last, starting one level below your self-rating. Every sentence is tagged with the vocab and grammar items it tests, so one spoken sentence becomes five or six facts. They're hand-written in `packages/corpus/data/es/placement.v1.json`, and a test checks every tag against the corpus.

<Screenshot name="placement-levels" caption="Self-rating, with the three ideas the app runs on: say it, don't wait, everything becomes a fact" />
<Screenshot name="placement-sentence" caption="One sentence per screen: the English, Next, and the recording light" />

**One clip per sentence.** The browser opens the microphone once and starts a new `MediaRecorder` for each sentence, so every Next closes exactly one clip. The clip uploads in the background while the next sentence is already on screen. No mic means a text box instead.

**Attempts, then the flow.** Each upload becomes a row in a new `attempts` table: the clip, plus a snapshot of what to check. The web service starts the `gradeAnswer` flow with the attempt id only (run arguments are capped at 4 MB, and audio doesn't belong in run history), using the attempt id as the idempotency key so a retried start can't grade twice. The flow has three steps: transcribe, grade, record. The first two retry with backoff. The last one appends one fact per checked item and marks the attempt graded in a single transaction, and only a pending attempt can move, so a replay writes nothing twice. If a step fails for good, the attempt is marked failed and the UI stops waiting for it.

Unlike `facts`, `attempts` is mutable: it's the grading inbox, not the record of what you know.

**Zero keys.** The fake provider simulates a learner at `FAKE_LEARNER_LEVEL` (B1 by default): it returns the reference answer with some checked words dropped, more often the further an item sits above that level, and takes a random 0.8 to 4 seconds per answer. The same attempt always gets the same transcript, so replays are deterministic, and the variable delay means grades land out of order.

**Landing on progress.** The progress page shows "5 of 8 graded" and checks every 5 seconds until nothing is pending, reloading its maps each time more grades land. Then it shows the placement level: the climb from A1 continues while each level's checked items are at least 70% right.

<Screenshot name="progress-grading" caption="Grades landing: the queue drains while the word map fills in" />
<Screenshot name="workflow-runs-out-of-order" caption="Dashboard: gradeAnswer runs finishing out of order" />

**What broke.** Render's local task server runs tasks but not flows yet (friction log #7), so `render workflows dev` can't run `gradeAnswer`. The flow body is a plain function, so a `gradeAnswerLocal` task runs the same body through a small inline `FlowContext` with the same retries, and the web service starts that task when `RENDER_USE_LOCAL_DEV=true`. On Render the real flow runs.

### Follow-up: a short placement read as C1

The placement thread caught it within the hour. A learner who rated themselves B1 and had their first sentences graded (18 to 34 words, all right) was estimated at about 5,300 to 6,400 words, C1. Every placement word is common (rank 3,400 at most), and with a vague prior a handful of right answers on common words let the curve swing up across the whole rare tail. The model was honest about it, with a range of 2,600 to 8,000, but the headline number was nonsense.

Two changes:

- **The placement level is now the prior.** `/api/progress` computes the placement level from the graded placement answers and passes it to the estimate as `levelHint`. `levelPrior` turns it into a prior on the curve that adds up to the middle of that level's band (2,250 words for B1), sd 0.6 on the intercept. That's roughly one level either way, and a few hundred answers override it. The same B1 learner now reads as about 2,900 to 3,050 words (range roughly 1,650 to 4,300).
- **The default prior is tighter** (intercept sd 1.5, not 2.5) for learners with no placement.

The simulation grew two learners far from the middle (a beginner at about 1,100 words and an advanced learner at about 6,100) and 25-word samples. Mean error across all 41 scenarios: 295 words with no level, 240 with the right placement level, and 402 when the placement is one level too high. That last case is the cost of trusting the placement: it washes out with more answers, as a test checks (1,000 answers from an advanced learner told "A2" land within 400 words of the unanchored estimate). `scripts/placement-estimates.ts` prints the before and after for every placement level.


## 2026-12-08: Real graders, without letting them fix your Spanish

The fake provider got real siblings. The research is in [Speech and grading providers](./providers.md); the short version is that every option costs well under a cent per answer, so the choice came down to one question: will the transcript say what the learner *actually* said?

Speech recognizers and audio LLMs lean toward fluent text. Fillers are easy to keep (most vendors have a flag), but nobody offers a flag for "don't turn *la problema* into *el problema*", and nobody publishes a test of it. Worse, a model that hears the clip *and* knows the expected answer tends to hear the expected answer. So the default real setup splits the job:

1. **Transcribe blind.** The transcriber gets the audio and a "write exactly what you hear, mistakes included" instruction, never the card. A test fails if the answer key ever leaks into that request.
2. **Grade from text.** A cheap model compares the transcript with the card and returns facts as strict JSON: one check per card item, with `slot`, `expected`, `produced`, UD `features`, `confusedWith` and `confidence` for the AI-ready ledger. A reply that skips an item is refused (a missing fact is not a correct fact); bad tags or ids are dropped.

`AI_PROVIDER=gemini` does both halves with one key. `gemini-audio` does it in one call, for comparison. `custom` mixes halves: Groq Whisper or OpenAI `gpt-transcribe` to listen, Gemini or an OpenAI-compatible model to grade. (A Claude grader was written and then dropped: it needed the Anthropic SDK, and the template is better with no extra dependency while Gemini does the job.) The fake provider stays the default, so a fresh fork still deploys with no keys.

**Guards.** Every paid call checks the day's spend in a new `ai_usage` table before it runs and records its cost after; past `AI_DAILY_BUDGET_USD` (default $1) grading fails with a message saying so. Output tokens and clip size are capped per call. Unknown models are priced high on purpose, so the guard errs toward stopping.

**Tests** run every adapter against recorded replies: what we send (blind prompt, schema, caps, no key in error messages) and how we read the answer. No test touches the network. The first live call, and a fixture set of deliberately wrong answers to compare listeners, waits for an API key.

## 2026-12-08: The placement drops the level picker

Taylor's call after trying it: don't ask people to guess their level. The placement now starts everyone at the bottom and ramps up in three stages: seven single words (house, then water, window, toy, ankle, fork, broom: A1 to C1 by frequency), seven short phrases ("my brother" up to "no matter how much I insist"), then eleven sentences from the old story set, A1 to C1. That's 25 steps, still one per screen, still ending whenever you tap "I've reached my limit".

Words test one vocab item each. Phrases and sentences test vocab plus grammar, so the ramp covers both. The level comes from the results only: the same climb as before (each level's checked items at least 70% right), pooled across words, phrases and sentences. That level is also what anchors the vocab estimate while answers are few, so nothing downstream changed. A fake B1 learner who answers the whole ramp now reads B1 on both the placement and the vocab estimate (about 2,200 words).

One thing to watch: someone who stops early has only a word and a phrase at their top level, so a single slip can drop them a level. That's fine for a first estimate, because every later answer folds into the same facts.

<Screenshot name="placement-ramp" caption="The placement starts with a single word" />

### Follow-up: the first live run, and a model that wasn't there

Taylor's first placement with a real key graded nothing. Every `gradeAnswerLocal` run failed at the transcribe step with `Gemini: HTTP 404: This model models/gemini-2.5-flash-lite is no longer available to new users`. The research had picked the cheapest Flash-Lite from Google's pricing page, which still lists it; the API refuses it to keys created after the cutoff. The default is now `gemini-3.5-flash-lite`, the model the error names. The adapter's error message carried Google's text straight through to the attempt and the workflow log, which made this a one-line diagnosis.

**Grading again, not answering again.** Those failed answers were all still there: the audio sits in `attempts` and every run is an event. What stopped a retry was the rule that `failed` was final, like `graded`. Now only `graded` is once per attempt (that's what keeps facts at most once). A failed answer can get a new run, which appends `run_started` and makes it pending again, and the start uses `<attempt id>:again<n>` as its idempotency key so a retried click doesn't start two. The progress page shows "N answers couldn't be graded (your recordings are saved)" with a **Grade them again** button, and `npm run regrade` does the same for every user after a configuration fix.

## 2026-12-08: The practice page: type it or say it

Until now the Practice link went nowhere useful: the scheduler and the session reducer existed, but no page drove them. `/practice` is that page. It's always English → Spanish, because producing the Spanish is the skill. Taylor asked for typed answers, and then for a choice, so there's a **Type / Speak** toggle that the browser remembers. Typing is a full mode, not a fallback: a text box, Enter for the next card. Speaking is hold-to-talk (the button or the space bar); letting go sends the clip and shows the next card.

Either way the learner never waits. Each answer goes to `POST /api/attempts`, which saves it and starts `gradeAnswer`, and the card changes at once. Grades come back by polling `/api/attempts?kind=practice` every 1.5 s while anything is pending, and each one goes into the same `session.ts` reducer the tests drive. To get it into the browser without a bundler, the web service serves the file with its types stripped (`node:module`'s `stripTypeScriptTypes`), so there's still only one copy. A miss shows a short "Whoops: house → casa" notice with the grader's line and comes back three cards later as a **second try**. That's retrieval right after feedback, which the learning-science notes ask for. The answer list under the card shows each grade landing, not always in order. A round ends with a short review: still to learn, fixed on the second try, and what the probes found.

**"I don't know" is a fact too.** The button counts as a miss straight away, so the answer shows and the card is re-queued without waiting. It's still saved as an attempt (`outcome = dont_know`) and still goes through `gradeAnswer`, so only the workflow ever writes the ledger. Its transcribe and grade steps decide by rule (`rule@1`: every item missed, nothing produced) with no model call, so it costs nothing. Every practice attempt also records `latency_ms` (card shown → first keystroke or start of recording), `hint_used`, `shown_at` and the card's `why`. Those are the signals the AI-ready ledger asked for: a quick right answer and a slow, hinted one aren't the same fact.

<Screenshot name="practice-typed" caption="Practice: typed answers, with grades landing out of order" />

### Follow-up: corrections instead of a results list

Taylor tried it and found it clunky: the list of every answer with its grade, plus the "Whoops" pop-ups, pulled attention away from the card. Both are gone. Now a wrong answer becomes a **correction card**, shuffled into the queue right after the card you're on (so nothing changes under you mid-answer). It shows the English, what you said (crossed out; for speech, the transcript), the right Spanish and the grader's one line, with a single **Got it** button. "I don't know" brings the correction up as the very next card.

Pressing Got it does two things. It appends a `correction_seen` event to the missed attempt (migration 007; the only event allowed after a grade, once per attempt), so the ledger can tell "missed and read the answer" from "missed and moved on". And it puts the item back in the queue as the third test card from there (other corrections don't count toward that gap), to be produced again from memory. That's still one retest per item per round, and the screen holds one card at a time.

## 2026-12-09: One card writer for every kind of practice

Taylor asked for different kinds of practice: Spanish → English as well as the other way, weak spots, verb drills. Then they asked whether there's a more universal way to do it than building each mode separately. There is. Every card now starts as a **card spec**: the item ids it must test (picked by the scheduler), a direction, and a length. One writer turns specs into cards, and the grader already checks item by item, so a sentence that tests a word and a grammar point writes a fact for each.

- **Length grows with mastery.** A word you're meeting for the first time is a single-word card. Once it's familiar it shows up in a short phrase, and once you can produce it, in a sentence alongside a grammar point you've met but not mastered. Probes stay single words because they're measurements, and grammar points are always sentences. You never choose sentences: they come to you as words get easier, which is the desirable-difficulty principle in the learning notes.
- **The modes are settings.** Direction: English → Spanish (the default), Spanish → English, or both. Focus: Mix (the scheduler as before), Weak spots (only misses and reviews of items that lapsed or carry a recurring mistake; no probes, no new grammar), or Verb drill (one tense over many verbs, verbs you already know first, so the work is the form). They're two drop-downs above the card, and changing one starts a new round.
- **Recognition is recorded but kept apart.** Spanish → English is easier and builds less speaking ability, so its facts carry a new skill, `recognize`, and are left out of mastery, spacing and every estimate. "Known" still means you can say it. In "both", new words are always asked in Spanish first.

**Writing cards without making anyone wait.** `POST /api/rounds` plans the specs (`planRound` in `packages/fold`, pure and tested like the scheduler), writes the single-word cards right there from corpus data, stores the round, and starts the `generateCards` workflow task for the phrases and sentences. The page starts on the word cards. When the task finishes, the new cards join the end of the session queue (a new `added` event in the session reducer), so the round gets harder as it goes. If the task can't start, or hasn't finished after 30 seconds, word cards fill the gaps. Rounds and cards are two new append-only tables (migration 008). A card is generated output that points at corpus ids; the corpus itself still lives in code.

**Every written card is checked.** The writer is the grader's own model (Gemini by default with a key), asked for six specs per call against a strict JSON schema, or the keyless fake: templates plus a small regular-verb conjugator, so a fresh fork still gets phrases and real drill cards ("she · to talk" → "habló"). Whatever writes them, `validateCard` has the last word: every target must be tested, every item must be a real corpus item with a skill it has, and every expected form must appear in the answer. A card that fails becomes a plain word card. A model that writes "mi hogar" for a card meant to test *casa* can't put a wrong fact in the ledger.

Not verified live yet: the Gemini writer is tested against recorded replies only.

<Screenshot name="practice-settings" caption="Practice settings: direction and focus, with a verb drill card" />

## 2026-12-10: Deploying with one Blueprint

`render.yaml` grew from the docs site alone to everything: the web service, the `dimelo-workflows` workflow service, Postgres, and a `dimelo-ai` environment group shared by the web and workflow services (`AI_PROVIDER=fake` by default). I checked each field against the current Blueprint spec first. Workflows need a `region` and take no `plan`, since compute is set per task in code. Plan IDs are now compute sizes (`0.5c-512mb`, Postgres `0.1c-256mb`), not `starter` / `basic-256mb`.

- **Free by default.** The web service and Postgres are on `free`, so a fork costs nothing to try. `preDeployCommand` isn't available on free web services, so migrations run in the start command (`npm run db:migrate && npm start -w @dimelo/web`). They're idempotent and hold an advisory lock, so a restart is safe.
- **One manual value.** The web service needs `RENDER_API_KEY` to start workflow runs, and a Blueprint has no way to hand a service a credential for its own workflow. It's a `sync: false` variable that Render asks for once. We used a scoped key that can only read workflows and run tasks. ([Friction log #8](friction-log.md))
- **Private network.** Both services take the database's internal `connectionString`, and they're in the same region (`oregon`), which the Workflows docs say is enough for runs to reach Postgres privately.
- **Cut for time.** The nightly cron that calls `generateCards` didn't make the deadline. Cards are written on demand when a round starts, so nothing depends on it.

**What broke.** The first Blueprint sync failed on the docs site: `incomplete explicit mapping pair` in `docs/index.md`. I'd edited a feature blurb in the VitePress frontmatter and left an unquoted `: ` in the middle of a YAML value. That was my mistake, not Render's, and Render's build log pointed straight at the line and column. The fix was to split the sentence, then run `npm run build:site` locally before pushing, which is now part of the checklist for any change to `docs/index.md`.

<Screenshot name="blueprint-sync" caption="Blueprint sync creating every service" />
<Screenshot name="first-green-deploy" caption="The first green deploy" />
<Screenshot name="workflow-runs-out-of-order" caption="Five gradeAnswer runs finishing out of order" />
<Screenshot name="flow-steps" caption="One gradeAnswer run: transcribe, grade, record" />

### Follow-up: speak, Space, next

Taylor missed the placement's rhythm on the practice page: say it, press Space, and the next card is already up. Practice had moved to hold-to-talk, which makes you think about the button. Now speaking is the default and works like the placement. The mic stays open while a test card is up, Space (or Enter, or the Next button) closes that card's clip and shows the next card at once, and the clip uploads and grades in the background. Correction cards don't record, and Space there means Got it. Typing is still one click away, and the choice is remembered.

## 2026-12-10: An agent that writes your lesson

Grading is a pipeline: transcribe, then grade, then save, in that order every time. The model never decides what happens next. So I added one piece of real agent work, small enough to finish in an afternoon: **buildLesson**, a Render Workflows flow where a model in a loop chooses its own tools and writes a short lesson on what you keep getting wrong.

- **Three tools.** `getWeakSpots` folds your ledger into the items you keep missing (`weakSpots` in `packages/fold`, pure and tested like the rest of the fold). It's bound to your user id on the server, so the model can't ask about anyone else. `lookupCorpus` returns a word's meanings and gender or a grammar point's rule and examples. `webSearch` runs one Gemini call grounded with Google Search, at most twice per lesson.
- **The model decides.** Each turn it either calls tools or answers with the lesson. It gets six turns, and on the last one tools are switched off (`functionCallingConfig: NONE`), so it always ends with a lesson. In the first live run Gemini called `getWeakSpots`, then `lookupCorpus` on three items, decided it didn't need a search, and wrote the lesson. That cost $0.0016.
- **Every turn is a step.** Each model call and each tool call is its own `ctx.step` with retries, so a run that fails on turn 4 resumes at turn 4 and doesn't pay again for turns 1 to 3. Gemini 3 sends thought signatures with its function calls, so model turns are kept verbatim in the step results and sent back unchanged.
- **Markdown only.** The lesson is stored as markdown in `lesson_results` (append-only, one result per lesson) and rendered on `/lesson`, where everything is escaped first and only headings, lists, bold, italics and https links are formatted. The page also shows the trace: which tool the agent called on which turn, and what came back.
- **Keyless.** With `AI_PROVIDER=fake`, a scripted agent runs the same loop (weak spots, then lookups, then one search, then writing) and reads the real tool results, so a fresh fork shows a real trace and a lesson built from your own answers.

**What broke.** The grounded search came back with HTTP 429 (no search quota on my free-tier key), and the step's retries would have failed the whole lesson. Search is optional, so a failed search now goes back to the model as a tool error ("Web search failed... write the lesson without it") and the lesson still gets written.

<Screenshot name="lesson-agent" caption="The lesson agent's trace and the lesson it wrote" />
