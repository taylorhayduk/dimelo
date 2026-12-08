# Overview

This tutorial walks through how Dímelo was built and deployed on Render, step by step, in the order it actually happened. Each step says whether it's built yet, and the [build log](/journey) has the unedited version, including what broke.

## What you'll build

A web app where an English speaker sees a prompt, says the Spanish answer out loud, and immediately moves to the next card. Grading happens in the background on Render Workflows, and each result lands back in the page as it finishes, possibly out of order.

The current scope is **vocabulary only**. Every graded answer becomes a fact in Postgres: which user, which word, used correctly or not. The app decides what to drill next from those facts.

## Architecture

```mermaid
flowchart LR
  user([Browser]) -->|answer| web[Web Service<br/>Express]
  web -->|save attempt| db[(Render Postgres)]
  web -->|start run with attempt ID| wf[Workflow<br/>gradeAnswer]
  wf -->|transcribe, grade| ai[AI provider<br/>fake by default]
  wf -->|append fact| db
  web -.->|results stream back| user
  cron[Cron Job] -->|nightly| gen[Workflow task<br/>generateCards]
  gen --> db
  site[Static Site<br/>this tutorial]
```

## What's included

| Service | Render type | What it does |
| --- | --- | --- |
| Web app | Web Service (Node) | Serves the practice UI, saves attempts, starts workflow runs |
| Grader | Workflow | Transcribes and grades answers, then records the fact |
| Database | Render Postgres | Vocab, users, attempts and the facts ledger |
| Deck builder | Cron Job | Triggers card generation each night |
| Tutorial | Static Site | This site, built from the repo's `docs/` folder |

## Steps

1. [Scaffold the repo](./01-scaffold) <Status state="done" />
2. [Schema: one ledger of facts](./02-schema) <Status state="done" />
3. [Background grading with Workflows](./03-workflows) <Status state="next" />
4. [Deploy with a Blueprint](./04-deploy) <Status state="next" />
