# Speech and grading providers

How Dímelo turns a learner's short spoken Spanish answer into ledger facts, which outside services can do it, what they cost, and why the template ships with the fake provider on and Gemini as the suggested first real one.

*Researched 2026-12-08. Prices change: check the linked pages before you rely on a number.*

## The job

Each answer is a 3–8 second clip of an English speaker attempting a Spanish sentence. We need two things from it:

1. **A verbatim transcript.** What they *said*, mistakes included. If they say *"la problema"* or *"ayer comía"* where *comí* was right, the transcript must say exactly that.
2. **Facts in the ledger's shape.** One check per card item: `itemId`, `skill`, `correct`, `errorTags` (from the corpus's `errorCategories`), plus the fields the [AI-ready ledger proposal](./ledger-ai-ready.md) adds: `slot`, `expected`, `produced`, `confusedWith`, `features`.

The learner never waits: grading runs in the `gradeAnswer` flow after they've moved on. So per-answer latency of a second or two doesn't matter. Cost, reliability and faithfulness do.

## The hard part: "don't fix my Spanish"

Two different things can make a transcript lie about the learner:

| Risk | Example | What vendors offer |
| --- | --- | --- |
| **Disfluency cleanup** | "eh… yo, yo fui" → "Yo fui" | Mostly solved by flags. Deepgram has [`filler_words`](https://developers.deepgram.com/docs/filler-words) and [`smart_format`](https://developers.deepgram.com/docs/smart-format) (leave off). Gemini Transcribe has a [`verbatim` mode](https://ai.google.dev/gemini-api/docs/transcribe) that keeps fillers, repeats and false starts (the docs call it the default; a [third-party review](https://eesel.ai/blog/gemini-3-5-transcribe) says "smart" cleanup is on, so set it explicitly). OpenAI lists "preserving filler words" as a [prompting use](https://developers.openai.com/api/docs/guides/speech-to-text). |
| **Grammar "correction" by the model's language prior** | "la problema" → "el problema", "comía" → "comí" | **No vendor flag for this, and no vendor publishes a test of it.** Every modern recognizer, and every audio LLM, leans toward fluent text. Research on L2 learner speech confirms off-the-shelf models drop hesitations ([Whisper Large V3 at 9.5% WER on learner speech before fine-tuning](https://arxiv.org/html/2506.04076v2)) but I found no published measurement of grammar errors being rewritten. |

The second risk is the one that would corrupt the ledger, and it is made worse by a third:

**Reference bias.** If the model that listens to the audio is also told the expected answer, it tends to hear the expected answer. A single "audio in, facts out" call has to see the card to grade it, so it carries this bias by construction.

What we do about it:

- **Transcribe blind.** The transcription call never sees the card's reference answer or expected forms. It gets only "this is a learner of Spanish; write exactly what you hear, errors and fillers included; never correct."
- **Grade from text.** A second, cheap text call compares the blind transcript with the card and emits facts as strict JSON.
- **Keep audio-direct as an experiment**, not the default, until it beats the blind pipeline on our own fixture set (below).
- **Measure it.** Before trusting any provider, run a small fixture set: about 20 clips Taylor records with deliberate, typical errors (gender, ser/estar, preterite/imperfect, missing *se*, a wrong word, a long "eh…"), and compare each provider's transcript with what was actually said. This costs cents but needs keys, so it waits for Taylor's go-ahead.

## Options

### Speech to text (blind, verbatim)

| Provider / model | Price | 5 s answer | Verbatim controls | Notes |
| --- | --- | --- | --- | --- |
| [Groq `whisper-large-v3-turbo`](https://console.groq.com/docs/speech-to-text) | $0.04 / hour, **10 s minimum** per request | $0.00011 | `prompt` (224 tokens) steers style, `language=es` | Fastest and cheapest. Whisper is known to tidy disfluent speech; prompt with a disfluent example. OpenAI-compatible endpoint. |
| [OpenAI `gpt-transcribe`](https://developers.openai.com/api/docs/models/gpt-transcribe) | $0.0045 / min | $0.00038 | `prompt`, `keywords`, `languages` | The current OpenAI model; `whisper-1` and the `gpt-4o-*-transcribe` models [shut down 2027-02-26](https://developers.openai.com/api/docs/guides/speech-to-text). No structured output. Accepts webm. |
| [Deepgram Nova-3](https://deepgram.com/pricing) (monolingual) | $0.0043 / min, per second, no minimum | $0.00036 | `filler_words=true`, `smart_format=false` | $200 free credit, no card. Not OpenAI-compatible (own API). |
| [AssemblyAI STT-3.7](https://www.assemblyai.com/pricing) | $0.21 / hour (+$0.05 for prompting) | $0.00029 | prompting (beta) | $50 free credit. Async job API (submit then poll), awkward for 5 s clips. |
| [Mistral Voxtral Mini Transcribe 3](https://www.eesel.ai/blog/voxtral-3-pricing) | $0.0035 / min | $0.00029 | none documented | Public preview. |
| [Gemini 3.5 Transcribe](https://ai.google.dev/gemini-api/docs/transcribe) | ≈ $0.005 / min ([estimate](https://eesel.ai/blog/gemini-3-5-transcribe)) | $0.0004 | explicit `verbatim` mode | Only vendor with a named verbatim mode. Uses the newer Interactions API. |
| Gemini Flash-Lite as a transcriber (prompted) | audio [$0.30–0.50 / M tokens](https://ai.google.dev/gemini-api/docs/pricing), 32 tokens/s | ≈ $0.0002 | prompt only | Same key as the grader below. An LLM, so instructions like "never correct" are followed, but it is also the most tempted to "improve". |

### Grader (text in, facts JSON out)

Prompt ≈ 900 tokens (rules, the card, the transcript), output ≈ 250 tokens of JSON.

| Model | Price per M tokens (in / out) | Per answer | Structured output |
| --- | --- | --- | --- |
| [Gemini 2.5 Flash-Lite](https://ai.google.dev/gemini-api/docs/pricing) | $0.10 / $0.40 | ≈ $0.0002 | JSON Schema; free tier |
| [Gemini 3.1 Flash-Lite](https://ai.google.dev/gemini-api/docs/models/gemini-3.1-flash-lite) | ≈ $0.25 / $1.50 (+ thinking) | ≈ $0.0006 | JSON Schema; free tier |
| Claude Haiku 5.5 (`claude-haiku-5-5`) | $0.10 / $0.50 (+ thinking at low effort) | ≈ $0.0004 | `output_config.format` JSON Schema. Not wired up: it needs the Anthropic SDK, and Gemini covers this role with no extra dependency. |
| OpenAI-compatible chat (OpenAI, Groq) | varies by model | — | `response_format: json_schema` |

### Audio in, facts out (one call)

| Model | Per answer | Notes |
| --- | --- | --- |
| Gemini 3.1 Flash-Lite / 2.5 Flash-Lite with audio | ≈ $0.0003–0.001 | Works, cheapest single call, but has reference bias (see above). |
| OpenAI `gpt-audio-mini` | — | [Deprecated](https://developers.openai.com/api/docs/models/gpt-audio-mini); Chat Completions only. Skip. |
| Claude | — | No audio input on the Claude API. Use Claude as the text grader only. |

## What it costs Dímelo

| Usage | Blind pipeline, Gemini for both | Groq Whisper + Gemini grader | Audio-direct Gemini |
| --- | --- | --- | --- |
| One answer | ≈ $0.0004–0.001 | ≈ $0.0003 | ≈ $0.0003–0.001 |
| Placement (25 answers) | ≈ $0.01–0.03 | ≈ $0.01 | ≈ $0.01–0.03 |
| A heavy practice day (100 answers) | ≈ $0.04–0.10 | ≈ $0.03 | ≈ $0.03–0.10 |

Every option is under a dime a day for one learner. Price is not the deciding factor; faithfulness is.

## Recommendation

1. **Default stays `AI_PROVIDER=fake`.** A fresh fork deploys and runs with no keys.
2. **First real setup: `AI_PROVIDER=gemini` with one `GEMINI_API_KEY`.** Two calls per answer: a blind verbatim transcription (audio in, no answer key), then a text grade with JSON Schema output. One key, a free tier for trying it, and the cheapest combination. Default model `gemini-3.5-flash-lite`. (`gemini-2.5-flash-lite` is cheaper but Google no longer serves it to new API keys: the first live run got HTTP 404 on every answer.)
3. **Swap halves by env var.** `TRANSCRIBE_PROVIDER=groq|openai|gemini` and `GRADE_PROVIDER=gemini|openai|groq` mix and match, so the fixture test can compare Groq Whisper, `gpt-transcribe` and Gemini as listeners against the same grader.
4. **`AI_PROVIDER=gemini-audio`** runs the one-call path for comparison.
5. **Guards on every call**, whichever provider: a per-call output-token cap, a clip-size cap, and a daily spend budget kept in Postgres (`ai_usage`). Over budget, grading fails fast with a clear message instead of spending.

Not wired up yet: Deepgram (own API shape; worth adding if the fixture test shows Whisper-family models rewriting grammar, since `smart_format=false` is the most literal setting on the list) and Gemini Transcribe's dedicated verbatim mode (Interactions API).

## Configuration

| Variable | Default | Meaning |
| --- | --- | --- |
| `AI_PROVIDER` | `fake` | `fake`, `gemini`, `gemini-audio`, or `custom` (use the two below) |
| `TRANSCRIBE_PROVIDER` | from `AI_PROVIDER` | `gemini`, `openai`, `groq` |
| `GRADE_PROVIDER` | from `AI_PROVIDER` | `gemini`, `openai`, `groq` |
| `GEMINI_API_KEY`, `OPENAI_API_KEY`, `GROQ_API_KEY` | — | Only the ones your choice needs |
| `GEMINI_MODEL` | `gemini-3.5-flash-lite` | Listener and grader model for Gemini |
| `TRANSCRIBE_MODEL` | `gpt-transcribe` (OpenAI), `whisper-large-v3-turbo` (Groq) | |
| `GRADE_MODEL` | `gpt-5-nano` (OpenAI); required for Groq | |
| `AI_MAX_OUTPUT_TOKENS` | `1200` | Hard cap per model call |
| `AI_LESSON_MAX_OUTPUT_TOKENS` | `2400` | Cap per lesson-agent turn (the last turn writes the whole lesson). Searches are billed at a pessimistic $0.035 each. |
| `AI_MAX_AUDIO_BYTES` | `1000000` | Clips above this are refused before any call (≈ 30 s of browser audio) |
| `AI_DAILY_BUDGET_USD` | `1` | Total spend per UTC day across all users; `0` turns real grading off |

## Sources

- OpenAI: [speech to text guide](https://developers.openai.com/api/docs/guides/speech-to-text), [gpt-transcribe](https://developers.openai.com/api/docs/models/gpt-transcribe), [gpt-4o-mini-transcribe](https://developers.openai.com/api/docs/models/gpt-4o-mini-transcribe.md), [gpt-audio-mini](https://developers.openai.com/api/docs/models/gpt-audio-mini)
- Google: [Gemini pricing](https://ai.google.dev/gemini-api/docs/pricing), [audio understanding](https://ai.google.dev/gemini-api/docs/audio), [transcription](https://ai.google.dev/gemini-api/docs/transcribe), [structured output](https://ai.google.dev/gemini-api/docs/generate-content/structured-output), [Gemini 3.1 Flash-Lite](https://ai.google.dev/gemini-api/docs/models/gemini-3.1-flash-lite)
- [Groq speech to text](https://console.groq.com/docs/speech-to-text), [Deepgram pricing](https://deepgram.com/pricing), [Deepgram filler words](https://developers.deepgram.com/docs/filler-words), [AssemblyAI pricing](https://www.assemblyai.com/pricing), [Voxtral pricing roundup](https://www.eesel.ai/blog/voxtral-3-pricing), [Gemini 3.5 Transcribe review](https://eesel.ai/blog/gemini-3-5-transcribe)
- [Filled pauses in L2 speech recognition (arXiv 2506.04076)](https://arxiv.org/html/2506.04076v2)
