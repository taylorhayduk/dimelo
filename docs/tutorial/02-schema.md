# 2. Schema: one ledger of facts <Status state="done" />

Dímelo stores what happened, not what it concluded. Every graded answer becomes one or more facts: in this attempt, this user showed this skill on this item, correctly or not, with these errors. Facts are only ever inserted, so "what should I study next" can always be recomputed from them.

## The corpus lives in code, the facts live in Postgres

A corpus is everything there is to learn in one language. Spanish is the only one today: 150 high-frequency words, each with English prompts, a priority and optional prerequisites. Each corpus is a folder of versioned JSON in `packages/corpus`, imported like any other module. It isn't a table. It changes only when the repo changes, every service loads the same files, and there's no seed step to forget or drift.

```
packages/corpus/data/es/
  corpus.json      what this corpus contains: kinds, skills, error categories
  vocab.v1.json    the 150 words
```

`corpus.json` is the manifest. It declares which skills an answer can show and which error categories a grader may use:

```json
{
  "id": "es",
  "version": 1,
  "title": "Spanish for English speakers",
  "kinds": ["vocab", "gram"],
  "skills": ["recall", "form", "agreement", "choice", "pronunciation"],
  "errorCategories": ["gender", "number", "tense", "aspect", "mood", "person", "lexical", "word-order", "spelling"]
}
```

Item ids name their corpus first: `es:vocab:casa:noun`. Error tags do the same: `es:gender:adj-agreement`.

## One table for every language

Postgres holds only what users did. `facts` has one row per (attempt, item, skill), and nothing in it names a language, so a second corpus needs no migration:

```sql
CREATE TABLE facts (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id        text NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  attempt_id     uuid NOT NULL,          -- one answer -> one or more facts
  corpus         text NOT NULL,          -- 'es', the prefix of item_id
  item_id        text NOT NULL,          -- 'es:vocab:blanco:adjective'
  skill          text NOT NULL,          -- 'recall', 'agreement', ...
  correct        boolean NOT NULL,
  score          real,                   -- optional partial credit, 0..1
  error_tags     text[] NOT NULL DEFAULT '{}',
  corpus_version integer NOT NULL,       -- which corpus the grader saw
  source         text NOT NULL CHECK (source IN ('typed','spoken')),
  grader         text NOT NULL,          -- 'fake@1', 'manual', or a model id
  prompt         text,
  answer         text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  CHECK (item_id LIKE corpus || ':%')
);
```

One spoken answer can light up several rows. *"The houses are white"* answered **"Las casas son blancos"**:

| item_id | skill | correct | error_tags |
| --- | --- | --- | --- |
| `es:vocab:casa:noun` | recall | ✓ | |
| `es:vocab:blanco:adjective` | recall | ✓ | |
| `es:vocab:blanco:adjective` | agreement | ✗ | `es:gender:adj-agreement` |

If the user says a different word entirely, the grader writes `recall ✗` for the word that was expected, tagged `es:lexical:...`.

There's no foreign key on `item_id` and no `CHECK` on `skill`, on purpose: there's no corpus table to point at, and each corpus declares its own skills. Instead, the web service and the `recordFacts` workflow task both validate every fact before writing:

```ts
import { validateFact } from "@dimelo/corpus";

validateFact({ itemId: "es:vocab:casa:noun", skill: "telepathy" });
// 'Unknown skill "telepathy" for corpus es (expected one of recall, form, ...)'
```

The task returns a rejection instead of throwing, because a thrown error would be retried, and retrying can't fix a bad id. It writes all of an attempt's facts in one statement, so an attempt is never half-recorded.

## Append-only, enforced by Postgres

Convention isn't enough for a ledger, so a trigger guards it. `UPDATE` and `TRUNCATE` always fail. `DELETE` fails unless the transaction opts in:

```sql
BEGIN;
SET LOCAL dimelo.allow_ledger_delete = 'on';
DELETE FROM facts WHERE user_id = $1;   -- "reset my ledger"
COMMIT;
```

Exactly one code path does that: the "reset my ledger" button.

## Migrations without an ORM

Migrations are plain numbered SQL files, applied in order under a Postgres advisory lock so two deploys starting at once can't race. The schema is short enough that the SQL is the documentation.

**Expected result:** after `npm run db:setup`, the only app table besides auth is `facts`, `GET /api/vocab` returns 150 Spanish items from the JSON, and trying to `UPDATE facts` raises `facts is append-only`.

<Screenshot name="postgres-facts" caption="The facts table filling up after a practice session" />
