# One ledger for vocab and grammar, across languages

> Design note, December 2026. Proposal only: nothing here has changed the schema or code yet.
> Today the app has one append-only table, `vocab_facts`, and a Spanish vocab corpus in
> `packages/corpus/data/vocab.v1.json`. The corpus stays JSON in the repo; Postgres holds only facts.
> Items marked **(guess)** fill gaps where earlier brainstorms (possibly called "utterances") weren't available.

## TL;DR

- A **fact** is the smallest graded observation: *this user, in this attempt, used this item, for this skill, correctly or not, with these error tags.* One spoken answer produces several facts that share an `attempt_id`.
- An **item id** is language-scoped and points into the JSON corpus: `es:vocab:casa:noun`, `zh:gram:measure-word:本`, `ar:vocab:كتب:verb`.
- The **skill** column says *what* about the item was tested (`recall`, `form`, `agreement`, `choice`, `pronunciation`), because "knowing a word" means different things in Spanish, Mandarin and Arabic.
- **Nothing language-specific lives in the ledger.** No column, enum value or constraint names a language feature; tones, roots and gender exist only in the JSON corpus. Spanish, Mandarin and Arabic are the stress test for that rule.
- Store facts at the finest grain only. **Roll-ups** (Arabic roots, Chinese characters, error categories) are derived in the fold from the corpus, so a corpus fix never means rewriting the ledger.
- The fold's state is a **map from (item, skill) to stats**, and stats form a monoid: partial folds combine. Counts, first and last seen, and error histograms combine in any order. Streaks and "recent errors" combine only in order (associative, not commutative), which is fine because facts have a total order `(created_at, id)`.
- The spaced-repetition model (ease, stability, due date) is **not** a monoid. It's a plain left fold per item. That's okay: items are independent, so the map is still parallel and cacheable by item.
- **This week:** generalise `vocab_facts` into `facts` (add `lang`, `skill`, `error_tags`, `corpus_version`), prefix ids with `es:`, build the monoid fold with a property test, and keep Spanish only. Mandarin and Arabic stay on paper.

## 1. Folds, briefly, and what actually matters here

**Fold** (`reduce`): walk a list with a step function `(state, event) → state`. Event sourcing is exactly this: current state is a fold over the event log, and replaying the log rebuilds it.

**Monoid**: a type with an `empty` value and an associative `combine` (`a <> (b <> c) == (a <> b) <> c`). If each event maps to a monoid value, the fold becomes `foldMap`: map every event, then combine. The payoff is that you can split the log anywhere, fold the pieces separately and combine the results. Gabriella Gonzalez's [Beautiful folds](https://github.com/Gabriel439/slides/blob/main/munihac/foldmap.md) talk and the [`foldl`](https://hackage.haskell.org/package/foldl) library show that folds built this way also compose: several statistics computed in one pass.

**Commutative monoid**: order doesn't matter either (`a <> b == b <> a`). That's the property CRDT counters rely on to merge replicas in any order. Counts, sums, min, max and set union are commutative.

**"Monadic fold"** (`foldM`) just means a fold whose step can do effects, such as reading the next page of facts from Postgres. Useful for streaming a big ledger, but it isn't where the design lives. The idea Taylor is reaching for is the **monoidal** one. (guess)

What this buys Dímelo:

1. **Snapshots.** `state(all facts) = snapshot(facts ≤ N) <> fold(facts > N)`. Cache a per-user snapshot and fold only the tail on each request.
2. **Parallel replays.** A Workflows task can fold chunks of the ledger independently and combine them.
3. **A test that proves it.** A property test checks `fold(xs ++ ys) == fold(xs) <> fold(ys)` for random splits. That one test catches most reducer bugs.

The honest limit: memory models like SM-2 or [FSRS](https://expertium.github.io/Algorithm.html) update ease or stability based on the previous state and the elapsed time. That's a sequential state machine, so it doesn't merge as plain data. Section 5 shows how to keep it anyway.

## 2. What differs across Spanish, Mandarin and Arabic

| | Spanish | Mandarin Chinese | Arabic (MSA) |
|---|---|---|---|
| Morphology | Fusional: one ending carries person, number, tense, mood (`hablábamos`) | Isolating: words don't inflect | Root and pattern: consonant root `k-t-b` plus a vowel template gives `kataba` (he wrote), `kitāb` (book), `maktab` (office) |
| Script | Latin, a few accents | Hanzi; pinyin for sound | Abjad, right to left; short vowels usually unwritten |
| Gender and agreement | Two genders; articles and adjectives agree with nouns | None | Two genders; verbs agree with subjects; dual number; numerals 3 to 10 take the *opposite* gender |
| Plurals | Regular suffix | None (context, or 们 for people) | Sound plurals plus unpredictable "broken" plurals (`kitāb` → `kutub`) |
| Tense and aspect | Rich tense; preterite vs imperfect aspect; subjunctive mood | No tense; aspect particles 了, 过, 着 | Perfect vs imperfect stems; moods on the imperfect |
| Hard for English speakers | ser vs estar, por vs para, gender, subjunctive | Tones, measure words (本, 个, 张…), 把 construction, word order | Root patterns, broken plurals, agreement, definiteness (`al-`, sun letters), iḍāfa |
| Grading from a spoken answer | Transcript is enough for most errors | Speech-to-text writes hanzi, so **tone errors mostly vanish** in the transcript (guess: needs a pronunciation-scoring API later) | Transcript usually lacks vowels, so case endings are mostly invisible; also MSA vs dialect |

Three consequences for the ledger:

1. **An item can't be a word form.** In Spanish the learnable unit is a lemma plus its inflections. In Mandarin it's a word (often two characters) plus its tones. In Arabic it's a lexeme that belongs to a root and a pattern. So items are **lemmas, constructions and (later) roots or characters**, and the corpus says how they relate.
2. **"Correct" isn't one bit.** Saying `blancos` for `blancas` is right on meaning and wrong on agreement. Saying 买 with the wrong tone is right on word choice and wrong on tone. The ledger needs a **skill** axis so both facts can be recorded.
3. **Grammar is just another item.** "Measure word 本 for books", "ser for identity" and "verb agrees with feminine subject" are items with ids, priorities and prerequisites, exactly like vocab. One table, one fold.

## 3. The schema

### Item ids (in the JSON corpus, not Postgres)

```
<lang>:<kind>:<key>[:<disambiguator>]
```

| kind | Example | Notes |
|---|---|---|
| `vocab` | `es:vocab:casa:noun`, `zh:vocab:买:verb`, `ar:vocab:كتب:verb` | Today's ids gain an `es:` prefix. Native script for the key (hanzi, not pinyin, because pinyin collides: `mǎi` 买 vs `mài` 卖). |
| `gram` | `es:gram:ser-identity`, `zh:gram:measure-word:本`, `ar:gram:verb-subject-gender` | Constructions and rules. |
| `root` | `ar:root:ك-ت-ب` | Later. Never written as facts; derived in the fold. |
| `char` | `zh:char:书` | Later. Same: derived. |

`lang` is an ISO 639-1 code. Corpus files move to `packages/corpus/data/<lang>/vocab.v1.json`, `.../gram.v1.json`, `.../errors.v1.json`. The corpus entry carries everything the fold needs to roll up: `root`, `chars`, `prerequisites`, `priority`.

### Skills (a small closed set, shared by all languages)

Each skill had to make sense in all three languages, or it didn't go in. A language may never exercise one (Mandarin has no `agreement`), but none is unique to one language.

| skill | Means | Typical in |
|---|---|---|
| `recall` | Produced the right item for the meaning | all |
| `form` | Inflected or spelled it right (conjugation, broken plural) | es, ar |
| `agreement` | Matched gender, number or person with another word | es, ar |
| `choice` | Picked the right one of a confusable set (ser/estar, 本/个) | all |
| `pronunciation` | Said it right out loud: tones in Mandarin, emphatic consonants and long vowels in Arabic, `r`/`rr` in Spanish | all (needs audio scoring) |

### Error tags (in the corpus, `errors.v1.json`)

`<lang>:<category>:<detail>`, where `category` is a short shared list borrowed from [Universal Dependencies feature names](https://universaldependencies.org/docs/u/feat/index.html) so that analytics can compare across languages: `gender`, `number`, `tense`, `aspect`, `mood`, `definite`, `tone`, `word-order`, `lexical`, `classifier`. The list lives in the corpus, not in a database `CHECK`, so adding a language (and, say, a `case` category for Arabic or German) never needs a migration.

Examples: `es:gender:adj-agreement`, `es:lexical:ser-for-estar`, `zh:classifier:generic-ge`, `zh:tone:3-as-2`, `ar:gender:verb-subject`, `ar:number:broken-plural-regularised`.

### The table

```sql
-- Proposal. Generalises today's vocab_facts; same append-only trigger.
CREATE TABLE facts (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id        text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  attempt_id     uuid NOT NULL,          -- one answer (an "utterance"?) -> many facts
  lang           text NOT NULL,          -- 'es' | 'zh' | 'ar'; redundant with item_id, kept for indexes
  item_id        text NOT NULL,          -- 'es:vocab:casa:noun', points into the JSON corpus
  skill          text NOT NULL CHECK (skill IN ('recall','form','agreement','choice','pronunciation')),
  correct        boolean NOT NULL,
  error_tags     text[] NOT NULL DEFAULT '{}',  -- only when correct = false
  corpus_version text NOT NULL,          -- 'es@1': which corpus the grader saw
  source         text NOT NULL CHECK (source IN ('typed','spoken')),
  grader         text NOT NULL,          -- 'fake@1', or a model id; lets you discount a bad grader later
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX facts_user_order_idx ON facts (user_id, created_at, id);
CREATE INDEX facts_user_item_idx  ON facts (user_id, item_id, skill);
```

Why one row per (attempt, item, skill) and not an `item_ids[]` array: every row then maps straight to one entry of the fold's map, SQL roll-ups are a plain `GROUP BY`, and an error tag attaches to the exact item and skill it's about.

What a fact doesn't hold: the prompt, transcript and explanation. Those describe the attempt, not each item, so they belong on an append-only `attempts` row keyed by `attempt_id`. **Fine to defer:** keep `prompt` and `answer` on facts this week if moving them costs time.

## 4. Worked examples

Each answer is graded into facts. The grader returns these from the corpus ids it was given with the card.

**Spanish.** Prompt *"The houses are white."* Expected `Las casas son blancas.` Said **"Las casas son blancos."**

| item_id | skill | correct | error_tags |
|---|---|---|---|
| `es:vocab:casa:noun` | recall | ✓ | |
| `es:vocab:blanco:adjective` | recall | ✓ | |
| `es:vocab:blanco:adjective` | agreement | ✗ | `es:gender:adj-agreement` |
| `es:gram:ser-identity` | choice | ✓ | |

**Mandarin.** Prompt *"I bought three books."* Expected `我买了三本书。` Said **"我买了三个书。"**

| item_id | skill | correct | error_tags |
|---|---|---|---|
| `zh:vocab:买:verb` | recall | ✓ | |
| `zh:vocab:书:noun` | recall | ✓ | |
| `zh:gram:measure-word:本` | choice | ✗ | `zh:classifier:generic-ge` |
| `zh:gram:le-completed` | recall | ✓ | |

No `pronunciation` fact is written: the transcript can't show tones, so the grader stays silent rather than guess. Absence of a fact is not a correct fact.

**Arabic.** Prompt *"The (female) teacher wrote the lesson."* Expected `كتبت المعلمة الدرس` (katabat al-muʿallimatu ad-dars). Said **"كتب المعلمة الدرس"** (kataba, masculine verb).

| item_id | skill | correct | error_tags |
|---|---|---|---|
| `ar:vocab:كتب:verb` | recall | ✓ | |
| `ar:vocab:معلم:noun` | form | ✓ | (feminine `معلمة` produced right) |
| `ar:vocab:درس:noun` | recall | ✓ | |
| `ar:gram:verb-subject-gender` | agreement | ✗ | `ar:gender:verb-subject` |

The corpus says `كتب` and `درس` have roots `ك-ت-ب` and `د-ر-س`. The fold credits `ar:root:ك-ت-ب` without anyone writing a root fact.

## 5. The fold

### State type

```ts
type Key = `${ItemId}|${Skill}`;

interface Stats {            // a monoid
  n: number;                 // attempts            combine: +
  correct: number;           // correct attempts    combine: +
  first: Instant;            // first seen          combine: min
  last: Instant;             // last seen           combine: max
  errors: Record<Tag, number>; //                   combine: pointwise +
  // order-sensitive parts: associative, not commutative
  run: { len: number; allCorrect: boolean; trailingCorrect: number };
  recentErrors: Tag[];       // last 5 tags         combine: takeLast(5, a ++ b)
}

type LedgerState = Map<Key, Stats>;   // combine: union, merging Stats on equal keys
```

`run` turns "current streak" into a monoid. For one fact, `{len: 1, allCorrect: c, trailingCorrect: c ? 1 : 0}`. Then:

```ts
combineRun(a, b) = {
  len: a.len + b.len,
  allCorrect: a.allCorrect && b.allCorrect,
  trailingCorrect: b.allCorrect ? a.trailingCorrect + b.len : b.trailingCorrect,
};
```

So `fold(facts) = facts.map(toState).reduce(combine, empty)`, and any split of the ordered log gives the same answer.

### Folding the examples

After the three answers above, plus Monday's earlier fact that `es:vocab:blanco:adjective|agreement` was correct:

| Key | n | correct | streak | errors |
|---|---|---|---|---|
| `es:vocab:blanco:adjective\|agreement` | 2 | 1 | 0 | `es:gender:adj-agreement: 1` |
| `zh:gram:measure-word:本\|choice` | 1 | 0 | 0 | `zh:classifier:generic-ge: 1` |
| `ar:gram:verb-subject-gender\|agreement` | 1 | 0 | 0 | `ar:gender:verb-subject: 1` |
| …the 9 correct keys | 1 | 1 | 1 | |

Monday's snapshot `{n:1, correct:1, run:{1, true, 1}}` combined with Tuesday's tail `{n:1, correct:0, run:{1, false, 0}}` gives `{n:2, correct:1, run:{2, false, 0}}`, which is what replaying both days from scratch gives.

### Derived views (pure functions of state plus corpus)

- **Roll-ups:** `rollup(state, corpus)` re-keys stats by `root`, `char` or error `category` and combines. Because `Stats` is a monoid, a roll-up is just another `foldMap`.
- **Cross-language weak spots:** group error tags by category. "You keep missing `gender` in Spanish and Arabic" falls out for free.
- **Scheduling:** the memory model (SM-2 now, FSRS later) is a left fold over **one key's** facts in order. Not a monoid, but keys are independent, so it runs per key, in parallel, and caches per key. The scheduler then ranks keys: due first, weighted by corpus `priority`, gated on `prerequisites`, boosted by `recentErrors`. That ranking is what "Why this card?" displays.

## 6. Build this week vs later

**This week (Spanish only, small diff while the ledger is empty):**

1. Rename `vocab_facts` to `facts`; add `lang`, `skill`, `error_tags`, `corpus_version`, `grader`; make `attempt_id` required. Keep the append-only trigger. Owned by the scaffold thread.
2. Prefix corpus ids with `es:` in the generator; write `errors.v1.json` with about 10 Spanish tags. Add a handful of `es:gram:*` items only if the grader needs them for `choice` facts (ser/estar is the obvious one).
3. Write `packages/fold`: `toState`, `combine`, `empty`, plus the per-key scheduler. Property test with fast-check: associativity and `fold(xs ++ ys) == fold(xs) <> fold(ys)`.
4. Fake grader emits multi-fact attempts like the examples, so the demo shows one spoken answer lighting up several items.

**Later:**

- `attempts` table for prompt, transcript and explanation.
- Mandarin and Arabic corpora; `root` and `char` roll-ups.
- Per-user snapshot table (`user_id, up_to_fact_id, state jsonb`).
- FSRS in place of SM-2.
- Tone and vowel grading via a pronunciation-assessment API (spoken Mandarin and Arabic).
- Weighting or excluding facts by `grader` when a model turns out to grade badly.

## Open questions for Taylor

1. Is an "attempt" what you called an "utterance"? (guess)
2. Should one wrong answer also write a `recall ✗` fact for the expected word when the user said a different word entirely? Proposed: yes, tagged `lexical:*`.
3. MSA only for Arabic, or one dialect? Proposed: MSA, since the corpus and grading both get easier.
