# 2. Vocab schema and facts <Status state="done" />

Dímelo stores what happened, not what it concluded. Every graded answer is a fact: this user used this word, correctly or not, at this time. Facts are only ever inserted, so "what should I study next" can always be recomputed from them.

## Two tables

`vocab_items` is the corpus, seeded from `packages/db/seed/vocab.json`: about 150 high-frequency words, each with a priority and optional prerequisites.

`vocab_facts` is the ledger. One row per word per answer, referencing the user:

```sql
CREATE TABLE vocab_facts (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id       text NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  vocab_item_id text NOT NULL REFERENCES vocab_items(id),
  correct       boolean NOT NULL,
  source        text NOT NULL CHECK (source IN ('typed','spoken')),
  attempt_id    uuid,   -- groups the facts from one answer
  prompt        text,   -- the English prompt shown
  answer        text,   -- what was typed, or the transcript
  created_at    timestamptz NOT NULL DEFAULT now()
);
```

## Append-only, enforced by Postgres

Convention isn't enough for a ledger, so a trigger guards it. `UPDATE` and `TRUNCATE` always fail. `DELETE` fails unless the transaction opts in:

```sql
BEGIN;
SET LOCAL dimelo.allow_ledger_delete = 'on';
DELETE FROM vocab_facts WHERE user_id = $1;   -- "reset my ledger"
COMMIT;
```

Exactly one code path does that: the "reset my ledger" button.

## Migrations without an ORM

Migrations are plain numbered SQL files, applied in order under a Postgres advisory lock so two deploys starting at once can't race. The schema is short enough that the SQL is the documentation.

**Expected result:** after `npm run db:setup`, `vocab_items` has 157 rows, and trying to `UPDATE vocab_facts` raises `vocab_facts is append-only`.

<Screenshot name="postgres-facts" caption="The facts table filling up after a practice session" />
