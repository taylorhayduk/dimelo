# Data notice

`data/es/vocab.v2.json` (and any other generated `data/<id>/vocab.v*.json`) is derived from these sources and is distributed under the
[Creative Commons Attribution-ShareAlike 4.0](https://creativecommons.org/licenses/by-sa/4.0/) license.
The generator code in `src/` and `scripts/` is part of this repository and carries the repository's license.

| Source | What we use | License |
| --- | --- | --- |
| [doozan/spanish_data](https://github.com/doozan/spanish_data) at commit `d23e4048b98f58fa75da92aa44295af418c31cd6` | `frequency.csv` (lemma ranking, forms) and `es-en.data` (English glosses, gender) | Repository: CC BY 4.0. `es-en.data`: CC BY-SA, from [English Wiktionary](https://en.wiktionary.org). `frequency.csv`: CC BY-SA, from hermitdave/FrequencyWords |
| [hermitdave/FrequencyWords](https://github.com/hermitdave/FrequencyWords) | Underlying word counts from OpenSubtitles 2018 | Content CC BY-SA 4.0, code MIT |
| [Wiktionary](https://en.wiktionary.org) contributors | Glosses, part of speech, noun gender | CC BY-SA 4.0 |

Changes made: lemmas filtered by part of speech and frequency, first current sense selected and
shortened, a small set of glosses replaced by hand (see `data/<id>/curation.json`), priority computed from
log frequency. Because of the ShareAlike terms, any redistributed modification of this data must keep
the same license and attribution.
