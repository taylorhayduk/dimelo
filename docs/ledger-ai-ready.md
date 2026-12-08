# Making the facts ledger AI-ready

**Status:** approved by Taylor 2026-12-08 and built in `packages/db/migrations/004_append_only_attempts.sql`, with one change Taylor asked for: **attempts are append-only too**. An `attempts` row is the answer as given; everything after (run started, transcribed, graded, failed) is a row in a new `attempt_events` table, and status is derived (the terminal event's kind, else pending). A unique index allows one terminal event per attempt, which keeps facts at-most-once on a replay. The `digest()` fold in section 4 is not built yet.
**Goal (Taylor):** the ledger should hold enough that an AI, later, can work out "the most important things to drill right now", including crossings like *comer in the imperfect*.

## TL;DR

Today a fact says *"item X, skill Y, right or wrong, in attempt Z."* That's enough for mastery and spacing, but an AI planner can't see **what was said versus what was expected**, **which word a grammar fact was about**, **what the user confused it with**, or **whether they hesitated or gave up**. Three small additions fix that, all language-agnostic:

1. **Six nullable columns on `facts`:** `slot`, `expected`, `produced`, `features`, `confused_with`, `confidence`.
2. **An append-only `attempts` table** for what belongs to the whole answer: prompt, expected answer, transcript, outcome (answered / didn't know / skipped), latency, hint, why the card was shown, grader explanation.
3. **A digest function** (pure fold) that turns a user's ledger into a page of plain text an LLM can reason over. No schema needed for this; it proves the first two are enough.

Every new column is nullable, so existing facts, the fold, the scheduler and tests keep working unchanged.

## 1. What an AI drill-planner needs, and what's missing

| The planner wants to know | Today | Gap |
|---|---|---|
| Which items are weak / due | ✓ fold over `correct` | |
| **Which word a grammar fact was about** (comer × imperfect) | Only "same attempt". A sentence with two verbs is ambiguous. | `slot` groups the facts about one word in the answer |
| **What they said vs. what was right** (comí vs. comía) | Only the whole transcript | `expected`, `produced` per fact |
| **Which form/slot failed** (1st person imperfect, not 3rd) | Lost | `features`: [Universal Dependencies](https://universaldependencies.org/u/feat/) features, e.g. `{"Tense":"Imp","Person":"1"}`. UD covers every language. |
| **What they confused it with** (conocer for saber) | A `lexical` tag on the expected word only | `confused_with`: the item id they actually used |
| **Whether to trust the grade** (STT mishearing) | Nothing | `confidence` 0..1 |
| **"I don't know" vs. a wrong guess** | Both are `correct=false` | `attempts.outcome` |
| **Hesitation** (right but slow = fragile) | Nothing | `attempts.latency_ms` |
| **Whether it was tested on purpose** (a probe vs. a word they volunteered) | Nothing | `attempts.card_kind`, `attempts.target_item_ids` |
| **What prompt / answer key the grade was against** | `prompt` on every fact, no expected answer | `attempts.prompt`, `attempts.expected` |
| **Why it was wrong, in words** | Nothing | `attempts.explanation` |
| **Which grader / prompt version** | `grader` ✓ | Convention: `model@promptVersion`, e.g. `claude-haiku-5-5@grade-3` |

Deliberately **not** added: audio (stays a ref on attempts, if at all), per-word timing, self-corrections inside one utterance (the transcript keeps them), and any derived state (roots, mastery, due dates stay in folds).

## 2. The proposed schema

```sql
-- 003_attempts.sql: one row per answer. Append-only, same trigger as facts.
CREATE TABLE attempts (
  id              uuid PRIMARY KEY,               -- = facts.attempt_id
  user_id         text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  corpus          text NOT NULL,
  corpus_version  integer NOT NULL,
  card_kind       text,                            -- 'review' | 'learn' | 'probe' | 'grammar' | 'placement' (scheduler's why)
  target_item_ids text[] NOT NULL DEFAULT '{}',    -- what the card set out to test
  prompt          text NOT NULL,                   -- in the prompt language
  expected        text,                            -- the answer key the grader used
  source          text NOT NULL CHECK (source IN ('typed','spoken')),
  answer          text,                            -- typed text or transcript
  outcome         text NOT NULL CHECK (outcome IN ('answered','dont_know','skipped','timeout')),
  latency_ms      integer,                         -- card shown -> answer started
  hint_used       boolean NOT NULL DEFAULT false,
  grader          text,                            -- 'fake@1', 'claude-haiku-5-5@grade-3'
  explanation     text,                            -- one plain-English line from the grader
  shown_at        timestamptz NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);

-- facts: six nullable columns. Old rows stay valid.
ALTER TABLE facts
  ADD COLUMN slot          smallint,   -- facts about the same word/span in one answer share a slot
  ADD COLUMN expected      text,       -- the form that was right here: 'comía'
  ADD COLUMN produced      text,       -- the form they said: 'comí' (NULL = omitted)
  ADD COLUMN features      jsonb,      -- UD features of the expected form: {"Tense":"Imp","Person":"1","Number":"Sing"}
  ADD COLUMN confused_with text,       -- item id they used instead: 'es:vocab:conocer:verb'
  ADD COLUMN confidence    real CHECK (confidence IS NULL OR confidence BETWEEN 0 AND 1);
```

`facts.prompt`, `facts.answer`, `facts.source` and `facts.grader` stay for now (nothing breaks) and move to `attempts` once gradeAnswer writes both. The rule for the grader: **one slot per word or span it judged; every fact about that span carries its slot, expected and produced.**

## 3. Worked examples

### comer × imperfect
*"When I was a kid, I ate a lot of fruit."* Expected `De niño, comía mucha fruta.` Said **"De niño, comí mucha fruta."** Spoken, 2.8 s to start.

| slot | item_id | skill | ✓ | expected | produced | features | error_tags |
|---|---|---|---|---|---|---|---|
| 1 | `es:vocab:comer:verb` | recall | ✓ | comía | comí | | |
| 1 | `es:vocab:comer:verb` | form | ✗ | comía | comí | `{"Tense":"Imp","Person":"1","Number":"Sing"}` | `es:aspect:preterite-for-imperfect` |
| 1 | `es:gram:imperfect` | form | ✗ | comía | comí | `{"Tense":"Imp"}` | `es:aspect:preterite-for-imperfect` |
| 2 | `es:vocab:fruta:noun` | recall | ✓ | fruta | fruta | | |

Slot 1 ties the word to the grammar. The planner can now ask *"how is comer doing in the imperfect?"* (join on attempt + slot) and *"does she miss the imperfect on all -er verbs or just comer?"* (group `es:gram:imperfect` facts by the vocab item in the same slot).

### A gender agreement slip
*"The houses are white."* Expected `Las casas son blancas.` Said **"Las casas son blancos."**

| slot | item_id | skill | ✓ | expected | produced | features | error_tags |
|---|---|---|---|---|---|---|---|
| 1 | `es:vocab:casa:noun` | recall | ✓ | casas | casas | | |
| 2 | `es:vocab:blanco:adjective` | recall | ✓ | blancas | blancos | | |
| 2 | `es:vocab:blanco:adjective` | agreement | ✗ | blancas | blancos | `{"Gender":"Fem","Number":"Plur"}` | `es:gender:adj-agreement` |
| 2 | `es:gram:adjective-agreement` | agreement | ✗ | blancas | blancos | `{"Gender":"Fem"}` | `es:gender:adj-agreement` |

`features` shows the slip is feminine-specific (number was right), which the tag alone doesn't.

### A wrong-word substitution
*"Do you know how to swim?"* Expected `¿Sabes nadar?` Said **"¿Conoces nadar?"**

| slot | item_id | skill | ✓ | expected | produced | confused_with | error_tags |
|---|---|---|---|---|---|---|---|
| 1 | `es:vocab:saber:verb` | recall | ✗ | sabes | conoces | `es:vocab:conocer:verb` | `es:lexical:saber-conocer` |
| 1 | `es:gram:saber-conocer` | choice | ✗ | sabes | conoces | `es:vocab:conocer:verb` | `es:lexical:saber-conocer` |
| 2 | `es:vocab:nadar:verb` | recall | ✓ | nadar | nadar | | |

No fact is written for conocer itself (it was right as a word, wrong in this place). `confused_with` lets a fold build a **confusion pairs** table (saber→conocer ×4, ser→estar ×3) that the planner can drill as contrast pairs.

### "I don't know"
The attempt has `outcome='dont_know'`, `answer=NULL`, and facts `recall ✗` for each target item with `produced=NULL`. The fold still counts it as a miss; the planner sees "never knew it" instead of "knows something confusable".

### Same idea in Mandarin
*"I bought three books."* Said **"我买了三个书。"** → slot 3: `zh:gram:measure-word:本` choice ✗, expected 本, produced 个, `confused_with: zh:gram:measure-word:个`. No features needed. Columns are identical; only the corpus differs.

## 4. An LLM-readable digest

A pure function `digest(corpus, facts, attempts, now)` in `packages/fold` renders a short text the planner LLM reads instead of raw rows. It's computed, never stored. Example:

```
LEARNER DIGEST · es · 2026-12-08 · 412 answers over 9 days · est. 1,340 words known (1,180–1,520)

DUE NOW (12): casa, blanco, saber, ... (review), es:gram:imperfect (grammar)

WEAK SPOTS (most errors in last 60 answers)
- es:gram:imperfect, form: 3/9 right. Errors: preterite-for-imperfect ×5.
    comer: comí for comía ×2 (1sg) · vivir: viví for vivía ×1 (1sg) · hablar: right ×3 (3sg)
    Pattern: misses only 1st person singular.
- es:gram:adjective-agreement: 6/10. Errors: feminine plural ×4, masculine ×0.
- avg latency on imperfect cards 3.9 s vs 1.7 s overall (fragile).

CONFUSION PAIRS
- saber → conocer ×4 (last 2 days ago) · ser → estar ×3 · por → para ×2

DIDN'T KNOW (outcome dont_know, never right yet)
- aprovechar, quedar (meaning "to remain"), el lunes pasado (es:gram:prepositions-time)

STRONG (no need to drill)
- present-regular-ar 14/14, ser-identity 11/12, top-250 vocab 96% known

LOW-CONFIDENCE GRADES IGNORED: 3 (spoken, confidence < 0.6)

RECENT ANSWERS (last 5)
- "When I was a kid, I ate a lot of fruit." → "De niño, comí mucha fruta." ✗ comí→comía
- "Do you know how to swim?" → "¿Conoces nadar?" ✗ saber/conocer
- ...
```

Every line in it comes straight from the proposed columns. A planner prompt like *"pick 10 cards that most reduce errors this week"* can then answer "imperfect 1sg on comer/vivir/beber, plus 3 saber/conocer contrast cards", which the ledger can't support today.

## 5. Cost and order

- Migration `003_attempts.sql` + `appendAttempt()` in `packages/db`, `FactInput` gains six optional fields, `validateFact()` checks `confused_with` is a corpus id and `features` keys are strings. About half a day with tests.
- gradeAnswer (being built in the placement thread) writes one attempt + its facts in one transaction, and the fake grader fills slot/expected/produced so the demo shows it.
- `digest()` in packages/fold with a snapshot test over the seeded demo learner. About half a day.
- architecture.html updated (ER diagram, gradeAnswer sequence).

## Decisions for Taylor

1. Approve the six fact columns and the attempts table as above?
2. `features` (UD morphology) is the most "extra" of the six. Keep it, or start without and let the AI read `expected` text? I recommend keeping it: it's what makes "fails only 1st person" visible without parsing Spanish.
3. Move `prompt/answer/source/grader` off facts now (cleaner, small migration) or later (zero risk this week)? I recommend later.
