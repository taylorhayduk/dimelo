# 2. Vocab schema and facts <Status state="done" />

Dímelo stores what happened, not what it concluded. Every graded answer is a fact: this user used this word, correctly or not, at this time. Facts are only ever inserted, so "what should I study next" can always be recomputed from them.

## The corpus lives in code, the facts live in Postgres

The corpus is the 150 high-frequency words Dímelo drills, each with English prompts, a priority and optional prerequisites. It's versioned JSON in `packages/corpus` (`data/vocab.v1.json`), imported like any other module. It isn't a table. It changes only when the repo changes, every service loads the same file, and there's no seed step to forget or drift.

```ts
import { vocab, getVocabItem, isVocabItemId } from "@dimelo/corpus";
```

Postgres holds only what users did. `vocab_facts` is the ledger: one row per word per answer, referencing the user. `vocab_item_id` is a corpus id like `vocab:casa:noun`, stored as text with no foreign key, since there's no corpus table to point at:

```sql
CREATE TABLE vocab_facts (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id       text NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  vocab_item_id text NOT NULL CHECK (vocab_item_id <> ''),  -- a corpus id
  correct       boolean NOT NULL,
  source        text NOT NULL CHECK (source IN ('typed','spoken')),
  attempt_id    uuid,   -- groups the facts from one answer
  prompt        text,   -- the English prompt shown
  answer        text,   -- what was typed, or the transcript
  created_at    timestamptz NOT NULL DEFAULT now()
);
```

The web service and the `recordVocabFact` task both check the id with `isVocabItemId()` before writing. The task returns a rejection instead of throwing, because a thrown error would be retried, and retrying can't fix a bad id.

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

**Expected result:** after `npm run db:setup`, the only app table besides auth is `vocab_facts`, `GET /api/vocab` returns 150 items from the JSON, and trying to `UPDATE vocab_facts` raises `vocab_facts is append-only`.

<Screenshot name="postgres-facts" caption="The facts table filling up after a practice session" />
