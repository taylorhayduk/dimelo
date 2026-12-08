# One ledger for any topic

> Design note, December 2026. **Steps 1 and 2 of section 7 are implemented** (the `facts` table, `es:` ids, `data/es/corpus.json`), with corpora limited to languages. The Render-concepts corpus is dropped.
> Today the app has one append-only table, `vocab_facts`, and a Spanish vocab corpus in
> `packages/corpus/data/vocab.v1.json`. The corpus stays JSON in the repo; Postgres holds only facts.
> **Decision (Taylor, 2026-12-08):** schema C below is approved. Dímelo stays a language trainer: every corpus is a language corpus named by its ISO 639-1 code (`es`, `zh`, `ar`, …). The Render-concepts corpus is only a thought experiment showing the ledger isn't tied to languages; it won't be built.
> Items marked **(guess)** fill gaps where earlier brainstorms (possibly called "utterances") weren't available.

## TL;DR

- **The ledger knows nothing about the topic.** It records *this user, in this attempt, showed this skill on this item, correctly or not, with these error tags.* What an item, a skill or an error *is* lives in the JSON corpus. Swap the corpus and the same table and fold drive a Mandarin trainer, an Arabic trainer or a Render-platform quiz.
- Stress tests: Spanish (heavy inflection), Mandarin (no inflection, tones, measure words), Arabic (root and pattern, unwritten vowels) and one non-language topic, Render Workflows concepts. All four fit with no schema change.
- One row per **(attempt, item, skill)**. Item ids are namespaced by corpus: `es:vocab:casa:noun`, `zh:gram:measure-word:本`, `render:concept:pass-ids-not-payloads`.
- The fold is a **monoid**: `Map<item|skill, Stats>`, where partial folds combine. That gives snapshots, parallel replays and one property test that proves the reducer.
- **Cost in the time box:** going universal costs about an hour more than a Spanish-only ledger, because the fold never needed to know the topic anyway. The real cost of a new topic is its corpus and grader prompt, not the database. **Recommendation:** build the universal ledger, ship only the Spanish corpus, and tell the universality story in the write-up.

## 1. Folds, briefly

**Fold** (`reduce`): walk a list with a step function `(state, event) → state`. Event sourcing is exactly this: current state is a fold over the event log, and replaying the log rebuilds it.

**Monoid**: a type with an `empty` value and an associative `combine` (`a <> (b <> c) == (a <> b) <> c`). If each event maps to a monoid value, the fold is `foldMap`: map every event, then combine. You can split the log anywhere, fold the pieces separately, and combine. Gabriella Gonzalez's [Beautiful folds](https://github.com/Gabriel439/slides/blob/main/munihac/foldmap.md) and the [`foldl`](https://hackage.haskell.org/package/foldl) library show that such folds also compose: many statistics in one pass.

**Commutative monoid**: order doesn't matter either. That's what CRDT counters rely on to merge replicas in any order. Counts, sums, min, max and set union qualify.

**"Monadic fold"** (`foldM`) is a fold whose step can do effects, such as paging facts out of Postgres. Handy for streaming, but the design lives in the **monoidal** idea. (guess about what Taylor meant)

What this buys Dímelo:

1. **Snapshots.** `state(all) = snapshot(facts ≤ N) <> fold(facts > N)`.
2. **Parallel replays.** A Workflows task can fold chunks and combine them.
3. **One test that proves it.** `fold(xs ++ ys) == fold(xs) <> fold(ys)` for random splits.

The limit: memory models like SM-2 or [FSRS](https://expertium.github.io/Algorithm.html) update from the previous state and elapsed time. That's sequential and doesn't merge as data. Section 6 keeps it per item.

## 2. Why "any topic" is plausible: the language stress test

If one schema survives three very different languages, a non-language topic is easy. The languages differ like this:

| | Spanish | Mandarin Chinese | Arabic (MSA) |
|---|---|---|---|
| Morphology | Fusional: one ending carries person, number, tense, mood (`hablábamos`) | Isolating: words don't inflect | Root and pattern: root `k-t-b` gives `kataba` (he wrote), `kitāb` (book), `maktab` (office) |
| Script | Latin, a few accents | Hanzi; pinyin for sound | Abjad, right to left; short vowels usually unwritten |
| Gender and agreement | Two genders; articles and adjectives agree | None | Two genders; verbs agree with subjects; dual; numerals 3 to 10 take the *opposite* gender |
| Plurals | Regular suffix | None | Sound plus unpredictable "broken" plurals (`kitāb` → `kutub`) |
| Tense and aspect | Rich tense; preterite vs imperfect; subjunctive | No tense; aspect particles 了, 过, 着 | Perfect vs imperfect stems; moods |
| Hard for English speakers | ser/estar, por/para, gender, subjunctive | Tones, measure words, 把, word order | Patterns, broken plurals, agreement, definiteness |
| Grading a spoken answer | Transcript shows most errors | Speech-to-text writes hanzi, so **tone errors vanish** (guess: needs pronunciation scoring later) | Transcripts lack vowels, so case endings vanish; MSA vs dialect |

What that forces on any schema:

1. **An item isn't a word form.** It's a lemma, a construction, a root or a character, and only the corpus knows how they relate.
2. **"Correct" isn't one bit.** `blancos` for `blancas` is right on meaning, wrong on agreement. So there's a **skill** axis.
3. **Grammar is just another item.** "Measure word 本 for books" has an id, a priority and prerequisites like any word.

Every one of those generalises: a Render concept, a chess opening or a music interval is also an item, with skills (recall it, apply it, pick it from look-alikes) and typical mistakes. Intelligent-tutoring research calls this the **knowledge component** model: each step of a task is tagged with the skills it exercises, which is how [CMU's DataShop](https://pslcdatashop.web.cmu.edu/help?page=kcm) logs learning across subjects. We're reusing a well-tested idea, which is good.

## 3. Five candidate schemas

**A. One table per kind** (`vocab_facts`, `grammar_facts`, `mistake_facts`). Today's shape, extended.
Simple SQL, strong constraints. But every new topic or kind is a migration, and a fact touching a word and a rule lands in two tables. Fails "universal" outright.

**B. Attempt row with a JSONB list of observations.**
`attempts(id, user_id, prompt, answer, observations jsonb)`, where observations is `[{item, skill, correct, tags}]`. Mirrors "one utterance = one row" (guess). One insert per answer, and the context sits next to its grades. But the fold has to unnest JSON, Postgres can't index or constrain inside it cheaply, and per-item SQL ("all my measure-word facts") is clumsy.

**C. Flat fact row keyed by corpus id, one row per (attempt, item, skill).** *(recommended)*
`facts(user_id, attempt_id, item_id, skill, correct, score, error_tags, corpus, corpus_version, grader, created_at)`. The topic lives in the id namespace and the corpus. Each row maps to one entry of the fold, `GROUP BY` does roll-ups, and nothing in the table names a topic.

**D. Entity-attribute-value triples.** `facts(subject, predicate, object, value)`, such as `(user1, answered-correctly, es:vocab:casa, true)`.
Maximally generic, so nothing ever needs a migration. But all meaning moves into conventions, types are lost, and the fold has to parse predicates. Generic in the bad way.

**E. xAPI statements.** Store [Experience API](https://github.com/adlnet/xAPI-Spec) statements (actor, verb, object, result, context) as JSON.
A real learning-records standard, which reads well in a DX write-up and works with LMS tooling. But it's verbose, built around URIs and LMS concepts, and still needs C's columns pulled out to fold efficiently. Worth a mention, not worth building. An xAPI export from C is a nice "later".

| | Universal | Fold-friendly | SQL-friendly | Effort this week |
|---|---|---|---|---|
| A. Table per kind | ✗ | ~ | ✓ | low (exists) |
| B. Attempt + JSONB | ✓ | ~ | ✗ | low |
| **C. Flat fact by corpus id** | **✓** | **✓** | **✓** | **low** |
| D. EAV triples | ✓ | ✗ | ✗ | medium |
| E. xAPI | ✓ | ✗ | ~ | high |

## 4. The recommended schema (C)

### Item ids (in the JSON corpus, not Postgres)

```
<corpus>:<kind>:<key>[:<disambiguator>]
```

`corpus` names a corpus package (`es`, `zh`, `ar`, `render`). `kind` and `key` mean whatever that corpus says. Use native script in keys (hanzi, not pinyin: `mǎi` 买 and `mài` 卖 would collide).

| Corpus | Examples |
|---|---|
| es | `es:vocab:casa:noun`, `es:gram:ser-identity` |
| zh | `zh:vocab:买:verb`, `zh:gram:measure-word:本` |
| ar | `ar:vocab:كتب:verb`, `ar:gram:verb-subject-gender` |
| render | `render:concept:pass-ids-not-payloads`, `render:concept:workflow-retries` |

### The corpus manifest defines the topic

Each corpus ships a `corpus.json` next to its items. A topic's vocabulary lives here, so the database never needs it:

```json
{
  "id": "es",
  "version": 1,
  "title": "Spanish for English speakers",
  "kinds": ["vocab", "gram"],
  "skills": ["recall", "form", "agreement", "choice", "pronunciation"],
  "errorCategories": ["gender", "number", "tense", "aspect", "mood", "lexical"],
  "files": ["vocab.v1.json", "gram.v1.json", "errors.v1.json"]
}
```

The `render` corpus might declare skills `recall`, `apply` and `choice`, and error categories `misconception` and `limit`. A shared core (`recall`, `choice`, `apply`) is recommended so cross-topic progress views work, but it's a convention, not a constraint. Error tags are `<corpus>:<category>:<detail>`; language categories borrow from [Universal Dependencies features](https://universaldependencies.org/docs/u/feat/index.html).

Roll-up links also live in the corpus: Arabic words carry `root`, Mandarin words carry `chars`, Render concepts carry `prerequisites`. The fold derives `ar:root:ك-ت-ب` stats from word facts, so nobody writes root facts and a corpus fix never rewrites the ledger.

### The table

```sql
-- Proposal. Generalises today's vocab_facts; same append-only trigger.
CREATE TABLE facts (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id        text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  attempt_id     uuid NOT NULL,          -- one answer (an "utterance"?) -> many facts
  corpus         text NOT NULL,          -- 'es' | 'zh' | 'ar' | 'render'; = prefix of item_id, kept for indexes
  item_id        text NOT NULL,          -- validated against the corpus in code, no FK
  skill          text NOT NULL,          -- validated against corpus.json skills, no CHECK
  correct        boolean NOT NULL,
  score          real,                   -- optional 0..1 partial credit; NULL means use correct
  error_tags     text[] NOT NULL DEFAULT '{}',
  corpus_version integer NOT NULL,       -- which corpus version the grader saw
  source         text NOT NULL CHECK (source IN ('typed','spoken')),
  grader         text NOT NULL,          -- 'fake@1' or a model id
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX facts_user_order_idx ON facts (user_id, created_at, id);
CREATE INDEX facts_user_item_idx  ON facts (user_id, item_id, skill);
```

Prompt, transcript and explanation describe the attempt, not each item, so they belong on an append-only `attempts` row. Fine to defer: keep `prompt` and `answer` on facts this week.

## 5. Worked examples

**Spanish.** *"The houses are white."* Expected `Las casas son blancas.` Said **"Las casas son blancos."**

| item_id | skill | correct | error_tags |
|---|---|---|---|
| `es:vocab:casa:noun` | recall | ✓ | |
| `es:vocab:blanco:adjective` | recall | ✓ | |
| `es:vocab:blanco:adjective` | agreement | ✗ | `es:gender:adj-agreement` |
| `es:gram:ser-identity` | choice | ✓ | |

**Mandarin.** *"I bought three books."* Expected `我买了三本书。` Said **"我买了三个书。"**

| item_id | skill | correct | error_tags |
|---|---|---|---|
| `zh:vocab:买:verb` | recall | ✓ | |
| `zh:vocab:书:noun` | recall | ✓ | |
| `zh:gram:measure-word:本` | choice | ✗ | `zh:classifier:generic-ge` |
| `zh:gram:le-completed` | recall | ✓ | |

No `pronunciation` fact: the transcript can't show tones, so the grader stays silent. A missing fact is not a correct fact.

**Arabic.** *"The (female) teacher wrote the lesson."* Expected `كتبت المعلمة الدرس`. Said **"كتب المعلمة الدرس"** (masculine verb).

| item_id | skill | correct | error_tags |
|---|---|---|---|
| `ar:vocab:كتب:verb` | recall | ✓ | |
| `ar:vocab:معلم:noun` | form | ✓ | |
| `ar:vocab:درس:noun` | recall | ✓ | |
| `ar:gram:verb-subject-gender` | agreement | ✗ | `ar:gender:verb-subject` |

**Render (non-language thought experiment, not built).** *"Your flow needs a 6 MB audio file. How does the task get it?"* Said **"Pass the audio as the task argument and retry if it fails."**

| item_id | skill | correct | error_tags |
|---|---|---|---|
| `render:concept:pass-ids-not-payloads` | apply | ✗ | `render:limit:args-4mb` |
| `render:concept:workflow-retries` | recall | ✓ | |

Same table, same columns, no migration.

## 6. The fold

```ts
type Key = `${ItemId}|${Skill}`;

interface Stats {              // a monoid
  n: number;                   // combine: +
  correct: number;             // combine: +   (or sum of score)
  first: Instant;              // combine: min
  last: Instant;               // combine: max
  errors: Record<Tag, number>; // combine: pointwise +
  // order-sensitive: associative, not commutative
  run: { len: number; allCorrect: boolean; trailingCorrect: number };
  recentErrors: Tag[];         // combine: takeLast(5, a ++ b)
}

type LedgerState = Map<Key, Stats>;  // combine: union, merging Stats on equal keys
```

`run` makes "current streak" a monoid. One fact is `{len: 1, allCorrect: c, trailingCorrect: c ? 1 : 0}`, and

```ts
combineRun(a, b) = {
  len: a.len + b.len,
  allCorrect: a.allCorrect && b.allCorrect,
  trailingCorrect: b.allCorrect ? a.trailingCorrect + b.len : b.trailingCorrect,
};
```

The order-sensitive parts are fine because facts have a total order `(created_at, id)`.

**Example.** On Monday `es:vocab:blanco:adjective|agreement` was right: `{n:1, correct:1, run:{1, true, 1}}`. Tuesday's fact above is `{n:1, correct:0, run:{1, false, 0}}`. Combined: `{n:2, correct:1, run:{2, false, 0}}`, identical to replaying both days from scratch.

**Derived views,** all pure functions of state plus corpus:

- **Roll-ups** re-key stats by root, character, prerequisite group or error category, then combine. Another `foldMap`.
- **Cross-topic weak spots** group error tags by category: "you keep missing `gender` in Spanish and Arabic".
- **Scheduling** runs the memory model (SM-2 now, FSRS later) as a left fold over **one key's** facts. Keys are independent, so it parallelises and caches per key. The ranker orders keys by due date, corpus `priority` and `prerequisites`, boosted by `recentErrors`. "Why this card?" shows exactly that.

## 7. Cost and what to build this week

Universal vs a language-only ledger, honestly:

| Piece | Extra cost for "any topic" |
|---|---|
| Table | About zero: `corpus` instead of `lang`, skill validated in code instead of a `CHECK` |
| Fold and scheduler | Zero: they never knew the topic |
| Corpus loader | About an hour: read `corpus.json`, validate ids, skills and tags against it |
| Grader prompt | Per topic, later: built from the manifest, but a good one still needs tuning per topic |
| UI copy | Small: "Spanish" comes from the `corpus.json` title |

**This week (Spanish only):**

1. Rename `vocab_facts` to `facts` with the columns above (migration 002 is still edited in place, so this is a small diff). Owned by the scaffold thread, after Taylor's OK.
2. Add `corpus.json` for `es`; prefix ids with `es:`; write about 10 error tags; add `es:gram:*` items only where the grader needs them (ser/estar first).
3. Write `packages/fold` (`toState`, `combine`, `empty`, per-key scheduler) with a fast-check property test.
4. Make the fake grader emit multi-fact attempts like the examples, so one spoken answer lights up several items in the demo.

**Later:** `attempts` table; `zh` and `ar` corpora (section 8); root and character roll-ups; snapshot table; FSRS; pronunciation scoring; xAPI export; weighting facts by `grader`.

**Positioning:** the template stays a Spanish trainer. One line in the write-up notes that the ledger and fold don't know the language, or even that it's a language.

## 8. Where corpora come from, for any language

**Vocab: generated by a script, no LLM tokens.** `packages/corpus` already does this for Spanish (frequency list plus Wiktionary glosses, pinned and checksummed). The same pipeline extends to other languages with one small adapter each:

| Step | Source | Notes |
|---|---|---|
| Frequency | [hermitdave/FrequencyWords](https://github.com/hermitdave/FrequencyWords), OpenSubtitles 2018 | About 60 languages including `es`, `zh_cn`, `ar`. CC BY-SA 4.0, same licence as today's data. Lists word *forms*, not lemmas; Chinese comes already segmented into words. |
| Lemmas and glosses | Wiktionary via [wiktextract](https://github.com/tatuylonen/wiktextract) dumps (kaikki.org) | Every language in one format: senses, part of speech, and `form_of` links that map `casas` to `casa`. CC BY-SA. kaikki.org is blocked from the cloud sandbox, so the download runs once on Taylor's Mac and the generator reads a pinned, checksummed file. |
| Mandarin shortcut | [complete-hsk-vocabulary](https://github.com/drkameleon/complete-hsk-vocabulary) | HSK words with pinyin, glosses and level. MIT. Better than frequency alone for learners. |

Hard cases: Arabic attaches clitics (`و` and, `ال` the, pronoun suffixes) to words, so raw frequency lists split one lexeme across many forms. Wiktionary's `form_of` covers part of that. A proper fix is an Arabic analyser such as CAMeL Tools, which is a "later". Arabic glosses are also for MSA, while subtitle frequencies mix in dialect.

**Grammar: hand-curated, small, cited.** No open, machine-readable, licence-clean grammar inventory spans languages. The authoritative lists are references you read, not data you import:

- Spanish: the Instituto Cervantes *Plan Curricular* grammar inventory, by CEFR level (A1 to C2).
- Mandarin: the official HSK 3.0 syllabus grammar points by level, and the Chinese Grammar Wiki (free to read, copyrighted).
- Arabic: no standard inventory; textbook sequences (for example, Al-Kitaab) are the de facto order.
- Universal Dependencies treebanks are useful for checking that the feature categories are right, not as a curriculum.

So the grammar corpus is 15 to 30 items per language, written in our own words, each citing the reference section it came from. Each item has an id, a title, a level, a one-line plain-English rule, two or three examples, its prerequisites and the error tags the grader may use. Writing 15 Spanish items with an LLM is a one-time cost of a few thousand tokens, reviewed by hand and committed. It is never regenerated at build time.

## Open questions for Taylor

1. Is an "attempt" what you called an "utterance"? (guess)
2. If the user says a different word entirely, also write `recall ✗` for the expected one? Proposed: yes, tagged `lexical`.
3. Keep `score` now, or add it only when a topic needs partial credit? Proposed: add now; it's one nullable column.
