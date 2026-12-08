# @dimelo/corpus

The vocab corpus Dímelo drills: the 150 most frequent Spanish content words (nouns, verbs, adjectives, adverbs), each with English prompts, a priority, and common inflected forms. It's generated once from open data and committed as [`data/es/vocab.v1.json`](data/es/vocab.v1.json), next to the corpus manifest [`data/es/corpus.json`](data/es/corpus.json). No LLM, no API keys, no cost.

## How it's built

```
frequency.csv (lemmatized OpenSubtitles counts) ─┐
                                                 ├─> buildCorpus() ─> data/es/vocab.v1.json ─> import { vocab } from "@dimelo/corpus"
es-en.data (English Wiktionary, parsed)    ──────┤
data/curation.json (hand fixes with reasons) ────┘
```

1. **Rank.** Lemmas come from [doozan/spanish_data](https://github.com/doozan/spanish_data) `frequency.csv`, which folds word forms from subtitle counts into lemmas (`es`, `fue`, `era` all count toward `ser`). Subtitles are spoken language, which matches a speaking trainer.
2. **Filter.** Keep nouns, verbs, adjectives and adverbs, most frequent first. Skip lemmas the source flags as duplicates.
3. **Gloss.** Take the first current sense from the Wiktionary data: skip obsolete, rare or slang senses, cross-references ("plural of"), narrowed senses ("(of color) light"), and inline grammar notes (`[+con]`).
4. **Curate.** [`data/curation.json`](data/curation.json) excludes, includes, or re-glosses a handful of items where Wiktionary's first sense isn't the everyday meaning (`deber` is "must", not "to owe"). Every entry has a reason, so the diff explains itself.
5. **Score.** `priority` is 1 to 100 from log frequency, so the scheduler can weight by it. `rank` is the raw order.
6. **Flag ambiguity.** `ambiguousWith` lists items that share an English prompt (`ahí` and `allí` are both "there"), so card generation knows to add context or accept either.

The output is deterministic: same sources and curation, byte-identical JSON.

## Item shape

```json
{
  "id": "es:vocab:casa:noun",
  "type": "vocab",
  "lemma": "casa",
  "pos": "noun",
  "gender": "f",
  "en": ["house"],
  "ambiguousWith": [],
  "rank": 44,
  "priority": 26,
  "prerequisites": [],
  "forms": ["casas"]
}
```

## Commands

```bash
npm run corpus:generate   # rebuild data/es/vocab.v1.json (downloads ~21 MB once into .cache/)
npm run corpus:check      # exit 1 if the committed JSON doesn't match a fresh build (for CI)
npm test -w @dimelo/corpus   # unit tests, offline, inline fixtures
```

Sources are pinned to a commit and verified by SHA-256 before use, so a changed upstream file fails loudly instead of silently changing the corpus.

To change the corpus, edit `data/es/curation.json` (or `DEFAULT_CONFIG` in `src/build.ts` for size and parts of speech), run `corpus:generate`, and review the JSON diff. There's no seed step: the corpus isn't stored in Postgres, and services import it directly. Facts keep the ids they were written with, so if an item leaves the corpus its old facts stay in the ledger; the fold should skip ids it doesn't know.

## Why not generate it with an LLM?

An LLM could write 150 glosses, but the result isn't reproducible, can't be diffed against a source, and costs tokens every time someone tweaks it. Open frequency data plus Wiktionary gets about 90% of the way for free. The remaining 10% is 18 hand-written overrides in `curation.json`, each with a reason. If the corpus grows past what's comfortable to review by hand, the natural next step is a one-off, cached LLM pass that only proposes curation entries for a human to accept, never writes the corpus directly.

## Known limits

- Nouns that come in gendered pairs (`padre`/`madre`, `chico`/`chica`) are folded into one lemma by the source. `forms` drops the partner when it's a different word (`madre`), but the count still includes it.
- Some forms are shared between lemmas (`sé` is counted under `ser` but is usually "I know", from `saber`). `forms` is for matching answers, not for parsing.
- Function words (`de`, `que`, `por`) are left out on purpose: they're hard to prompt from English in isolation. Add any you want drilled under `include` in `curation.json`.

## License

The generated data is CC BY-SA 4.0. See [NOTICE.md](NOTICE.md).
