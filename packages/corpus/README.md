# @dimelo/corpus

What Dímelo teaches, as versioned JSON in the repo. One folder per language under `data/`, each with a manifest (`corpus.json`), hand fixes (`curation.json`) and generated item files. Today that's Spanish: **8,000 vocab lemmas from A1 to C1**, built from open data with no LLM, no API keys and no cost. Plus **240 grammar points from A1 to C1**, written by hand (see [Grammar](#grammar)).

## How vocab is built

```
corpus.json (sources, CEFR bands, POS) ─┐
frequency source ──> adapter ──> LemmaRow[] ─┤
dictionary source ─> adapter ──> DictEntry ──┼─> buildVocab() ─> data/<id>/vocab.vN.json ─> import { corpora } from "@dimelo/corpus"
curation.json (fixes with reasons) ──────────┘
```

The generator is the same for every language. A language differs only in its folder: which **adapter** reads its sources, which **sources** (pinned by URL and SHA-256), and how frequency ranks map to **CEFR levels**.

1. **Rank.** Lemmas are ranked by spoken frequency (OpenSubtitles), which suits a speaking trainer.
2. **Filter.** Keep the parts of speech the manifest allows, most frequent first. Skip lemmas the adapter flags as unusable (`skipFlags`).
3. **Gloss.** Take the first current sense from Wiktionary: skip obsolete, rare, vulgar or slang senses, cross-references ("plural of"), narrowed senses ("(of color) light"), and inline grammar notes (`[+con]`).
4. **Curate.** `curation.json` excludes, includes or re-glosses items where Wiktionary's first sense isn't the everyday meaning (`deber` is "must", not "to owe"). Every entry has a reason.
5. **Level.** Rank decides the CEFR level through cumulative bands in `corpus.json` (Spanish: A1 to 750, A2 to 1,500, B1 to 3,000, B2 to 5,000, C1 to 8,000).
6. **Score.** `priority` is 1 to 100 from log frequency. `rank` is the raw order.
7. **Flag ambiguity.** `ambiguousWith` lists items that share an English prompt (`ahí` and `allí` are both "there"), so card generation knows to add context or accept either.

The output is deterministic, and written one item per line so a regenerate diffs as one line per changed item.

### Adapters

| Adapter | Use for | Frequency | Dictionary | Notes |
| --- | --- | --- | --- | --- |
| `doozan` | Spanish | [doozan/spanish_data](https://github.com/doozan/spanish_data) `frequency.csv`, already lemmatized | same repo, `es-en.data` (parsed Wiktionary) | Best quality for Spanish: someone already did the lemmatization. |
| `kaikki` | Any language | [hermitdave/FrequencyWords](https://github.com/hermitdave/FrequencyWords) (word forms, ~60 languages) | [kaikki.org](https://kaikki.org/dictionary/rawdata.html) Wiktextract JSONL for that language | Folds word forms into lemmas through Wiktionary's own form-of links. Carries pinyin (`romanization`), vowelled Arabic (`canonical`) and roots (`root`). Tested on fixtures for Spanish, Mandarin and Arabic; no real non-Spanish corpus is built yet. |

To add a language with `kaikki`: create `data/<id>/corpus.json` with `"adapter": "kaikki"`, a `frequency` source (`.../content/2018/<code>/<code>_50k.txt`) and a `dictionary` source (`kaikki.org-dictionary-<Language>.jsonl`), each with its SHA-256; add an empty `curation.json`; run `npm run corpus:generate -- --lang <id>`; then add the id to `corpora` in `src/index.ts`. kaikki.org is blocked from some sandboxed build environments, so the first download may need a normal machine.

### What the CEFR level means (and doesn't)

There is no open, CEFR-graded Spanish word list with a license we can ship, so levels come from frequency bands. Published estimates of vocabulary size per level vary a lot, and mostly count word families rather than lemmas: [Milton & Alexiou](https://www.enl.auth.gr/gala/14th/Papers/English%20papers/Milton&Alexiou.pdf) put C1 learners around 3,750 to 4,500 words, and [Paul Nation's summary](https://wgtn.ac.nz/lals/resources/paul-nations-resources/vocabulary-lists/vocabulary-cefr-and-word-family-size/vocabulary-and-the-cefr-docx) suggests 5,000 to 6,000 word families for C1. A word family covers several lemmas, so 8,000 lemmas is a reasonable C1 target. The bands are a scheduling hint, not a certification: subtitle frequency puts `víctima` in A1 because of crime dramas. Change the bands in `corpus.json` if you have a better mapping.

## Item shape

```json
{"id":"es:vocab:casa:noun","type":"vocab","lemma":"casa","pos":"noun","level":"A1","en":["house"],"gender":"f","ambiguousWith":[],"rank":104,"priority":71,"prerequisites":[],"forms":["casas"]}
```

Optional fields appear only when the source has them: `gender` (nouns), `romanization`, `canonical`, `root`.

## Commands

```bash
npm run corpus:generate                 # rebuild every language (downloads sources once into .cache/)
npm run corpus:generate -- --lang es    # one language
npm run corpus:check                    # exit 1 if a committed file doesn't match a fresh build (for CI)
npm run test:corpus                     # unit tests, offline, inline fixtures
```

There's no seed step: the corpus isn't stored in Postgres, and services import it. Facts keep the ids they were written with, so if an item leaves the corpus its old facts stay in the ledger; the fold should skip ids it doesn't know.

## Grammar

[`data/es/gram.v1.json`](data/es/gram.v1.json) holds **240 Spanish grammar points** (A1 46, A2 49, B1 52, B2 48, C1 45), written by hand in our own words. The Instituto Cervantes *Plan Curricular* (PCIC) grammar inventory is the reference for scope and level. PCIC is free to read but copyrighted, so nothing is copied from it; each item cites the PCIC section it falls under.

```json
{"id":"es:gram:hay-existence","type":"gram","level":"A1","title":"hay for 'there is / there are'","rule":"Use hay (never changes) to say something exists; use estar for where a specific thing is.","examples":[{"es":"Hay un banco cerca. El banco está allí.","en":"There's a bank nearby. The bank is there."}],"prerequisites":["es:vocab:haber:verb","es:gram:estar-location-state"],"skills":["choice"],"errorTags":["es:lexical:estar-for-hay"],"refs":["PCIC Gramática: El verbo"]}
```

`test/data.test.ts` checks every item: unique ids, a declared level, at least one example, skills and error-tag categories from `corpus.json`, and prerequisites that exist at the same or an earlier level.

### Coverage against the PCIC grammar inventory (A1 to C1)

| PCIC section | Coverage | Notes |
| --- | --- | --- |
| Noun, adjective, article | Covered | Gender, number, tricky and meaning-changing genders, agreement, position, shortened forms, comparison, word-building suffixes and prefixes, generic and omitted articles, neuter *lo*. |
| Demonstratives, possessives | Covered, merged | One point each for demonstratives (*esto/eso* folded in), short and long possessives. |
| Quantifiers | Covered | Numbers, ordinals, indefinites and negatives, *todo*, collectives. Fractions and percentages are only touched on. |
| Pronouns | Covered | Subject, object, double object, position, every use of *se*, *leísmo*, *vos*. |
| Adverbs | Partly, merged | *-mente*, frequency, *muy/mucho*, *bien/mal*. Most adverbial phrases are in the discourse-marker points instead. |
| Verb (tenses and moods) | Covered | Every indicative and subjunctive tense to C1, imperatives, conditionals, *-se* forms, and recognising the future subjunctive. Conjugation is taught by pattern, not verb by verb: specific irregular forms live in each vocab item's `forms`. |
| Verb phrases (periphrases) | Covered | Phase, aspect, obligation and probability phrases. |
| Prepositional phrases | Covered | *por/para* (3 points), verbs with fixed prepositions, formal prepositions. Not every verb–preposition pair. |
| Simple sentence | Covered | Negation, questions, word order and focus, passives, impersonals, exclamations, punctuation. |
| Coordination | Covered | *y/e*, *o/u*, *pero/sino*, *ni*. |
| Subordination | Covered | Mood in noun clauses, relatives, and time, cause, purpose, condition, concession, result, comparison and manner clauses, reported speech. |
| Discourse markers | Included, though PCIC files them under discourse rather than grammar | Spoken and written connectors at B1 to C1. |

Left out on purpose: C2; the separate PCIC inventories for pronunciation, spelling (beyond accents and punctuation), language functions and pragmatics; and exhaustive lists (every irregular verb, every verb–preposition pair), which the vocab corpus and the grader handle better than one card each. PCIC splits grammar far more finely than 240 points, so small neighbouring points are merged into one teaching point.

The levels and section labels are the author's reading of PCIC, not a line-by-line check. A review by a Spanish teacher is the right next step before calling it authoritative.

## Known limits

- Some forms are shared between lemmas (`sé` is counted under `ser` but is usually "I know", from `saber`). `forms` is for matching answers, not for parsing.
- Nouns in gendered pairs (`padre`/`madre`) are folded into one lemma by the Spanish source. `forms` drops the partner when it's a different word, but the count includes it.
- About 1% of candidates have no usable gloss and are skipped. Gloss quality falls off in the C1 band, where Wiktionary's first sense is more often technical. `curation.json` is the fix.
- Arabic clitics (`و`, `ال`, pronoun suffixes) split one word across many subtitle forms. The kaikki adapter only folds forms Wiktionary lists; a morphological analyser is the proper fix.

## License

The generated data is CC BY-SA 4.0. See [NOTICE.md](NOTICE.md).
