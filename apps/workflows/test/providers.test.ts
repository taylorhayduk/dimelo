// Real provider adapters against recorded replies: no network, no keys, no cost.
// Each test checks what we send (blind transcription, schema, caps) and how we
// read the reply (grade, usage for the spend guard, errors).
import { describe, it, expect } from "vitest";
import { getPlacementSentence } from "@dimelo/corpus";
import type { AttemptCard } from "@dimelo/db";
import { providersFromEnv, ProviderConfigError } from "../src/providers/index.js";
import { geminiAudioGrader, geminiGrader, geminiTranscriber } from "../src/providers/gemini.js";
import { GROQ_BASE, openaiGrader, openaiTranscriber } from "../src/providers/openai.js";
import { anthropicGrader } from "../src/providers/anthropic.js";
import { ProviderError } from "../src/providers/http.js";
import { GraderOutputError } from "../src/providers/prompt.js";
import { BudgetExceededError, ClipTooLongError, limitsFromEnv, memorySpendGuard } from "../src/providers/spend.js";

const s = getPlacementSentence("es:placement:16")!; // "Si tuviera más tiempo, me quedaría aquí un año entero."
const card: AttemptCard = { prompt: s.en, reference: s.es, level: s.level, items: s.items };
const audio = Buffer.from("pretend-opus-bytes");
const attemptId = "00000000-0000-0000-0000-000000000001";
const limits = limitsFromEnv({});

/** A grade reply in the shared schema: every item right except the subjunctive. */
function gradeJson(extra: object = {}) {
  return JSON.stringify({
    ...extra,
    checks: card.items.map((c, i) => c.itemId === "es:gram:imperfect-subjunctive-form"
      ? { itemId: c.itemId, skill: c.skill, slot: 1, expected: "tuviera", produced: "tenía", correct: false, errorTags: ["es:mood:subjunctive-needed"], confusedWith: null, features: "Mood=Sub|Tense=Imp", confidence: 0.8 }
      : { itemId: c.itemId, skill: c.skill, slot: i + 1, expected: c.expect, produced: c.expect, correct: true, errorTags: [], confusedWith: null, features: "", confidence: 0.95 }),
    feedback: "Close! After “si” here, say “tuviera”.",
  });
}

type Sent = { url: string; headers: Record<string, string>; body: string | FormData };

/** A fetch that records what was sent and answers with canned replies, in order. */
function recorder(...replies: { status?: number; json: unknown }[]) {
  const sent: Sent[] = [];
  const fetch = (async (url: string | URL, init?: RequestInit) => {
    sent.push({ url: String(url), headers: (init?.headers ?? {}) as Record<string, string>, body: init?.body as string | FormData });
    const r = replies.shift() ?? { status: 500, json: { error: { message: "no more canned replies" } } };
    return new Response(JSON.stringify(r.json), { status: r.status ?? 200, headers: { "content-type": "application/json" } });
  }) as typeof globalThis.fetch;
  return { fetch, sent };
}

const geminiReply = (text: string, opts: { finishReason?: string; audioTokens?: number } = {}) => ({
  json: {
    candidates: [{ content: { parts: [{ text }] }, finishReason: opts.finishReason ?? "STOP" }],
    usageMetadata: {
      promptTokenCount: 900 + (opts.audioTokens ?? 0), candidatesTokenCount: 250, thoughtsTokenCount: 40,
      promptTokensDetails: opts.audioTokens ? [{ modality: "TEXT", tokenCount: 900 }, { modality: "AUDIO", tokenCount: opts.audioTokens }] : [{ modality: "TEXT", tokenCount: 900 }],
    },
  },
});

describe("Gemini", () => {
  const cfg = (fetch: typeof globalThis.fetch, guard = memorySpendGuard(1)) => ({ apiKey: "test-key", model: "gemini-2.5-flash-lite", guard, limits, fetch });

  it("transcribes blind: the request carries the audio but never the card's answer", async () => {
    const { fetch, sent } = recorder(geminiReply(" Si tenía, eh, más tiempo, me quedo aquí un año entero.\n", { audioTokens: 160 }));
    const guard = memorySpendGuard(1);
    const t = await geminiTranscriber(cfg(fetch, guard)).transcribe({ attemptId, audio, audioType: "audio/webm;codecs=opus", card });
    expect(t).toBe("Si tenía, eh, más tiempo, me quedo aquí un año entero.");
    expect(sent[0].url).toBe("https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-lite:generateContent");
    expect(sent[0].headers["x-goog-api-key"]).toBe("test-key");
    const body = JSON.parse(sent[0].body as string);
    expect(body.contents[0].parts[0].inline_data).toEqual({ mime_type: "audio/webm", data: audio.toString("base64") });
    for (const leak of [s.es, "tuviera", "entero"]) expect(sent[0].body as string).not.toContain(leak);
    expect(guard.log[0]).toMatchObject({ purpose: "transcribe", provider: "gemini", audioTokens: 160, inputTokens: 900, outputTokens: 290, attemptId });
  });

  it("grades with a JSON schema and returns ledger-ready checks", async () => {
    const { fetch, sent } = recorder(geminiReply(gradeJson()));
    const g = await geminiGrader(cfg(fetch)).grade({ transcript: "si tenía más tiempo me quedaría aquí un año entero", card });
    expect(g.correct).toBe(false);
    expect(g.checks.find((c) => !c.correct)).toMatchObject({ expected: "tuviera", produced: "tenía", features: { Mood: "Sub", Tense: "Imp" } });
    const body = JSON.parse(sent[0].body as string);
    expect(body.generationConfig).toMatchObject({ responseMimeType: "application/json", maxOutputTokens: 1200, temperature: 0 });
    expect(body.generationConfig.responseJsonSchema.properties.checks).toBeTruthy();
  });

  it("uses low thinking instead of temperature on Gemini 3 models", async () => {
    const { fetch, sent } = recorder(geminiReply(gradeJson()));
    await geminiGrader({ ...cfg(fetch), model: "gemini-3.1-flash-lite" }).grade({ transcript: "x", card });
    const gc = JSON.parse(sent[0].body as string).generationConfig;
    expect(gc.thinkingConfig).toEqual({ thinkingLevel: "low" });
    expect(gc.temperature).toBeUndefined();
  });

  it("says so when the output-token cap cut the reply off", async () => {
    const { fetch } = recorder(geminiReply("{\"checks\": [", { finishReason: "MAX_TOKENS" }));
    await expect(geminiGrader(cfg(fetch)).grade({ transcript: "x", card })).rejects.toThrow(/AI_MAX_OUTPUT_TOKENS/);
  });

  it("one-call audio path returns the transcript and the grade together", async () => {
    const { fetch, sent } = recorder(geminiReply(gradeJson({ transcript: "si tenía más tiempo me quedaría aquí un año entero" }), { audioTokens: 160 }));
    const { transcript, grade } = await geminiAudioGrader(cfg(fetch)).listen({ attemptId, audio, audioType: "audio/ogg", card });
    expect(transcript).toBe("si tenía más tiempo me quedaría aquí un año entero");
    expect(grade.checks).toHaveLength(card.items.length);
    expect(Object.keys(JSON.parse(sent[0].body as string).generationConfig.responseJsonSchema.properties)[0]).toBe("transcript");
  });
});

describe("OpenAI-compatible (Groq, OpenAI)", () => {
  it("sends Groq Whisper a blind verbatim prompt, Spanish, and bills the reported duration", async () => {
    const { fetch, sent } = recorder({ json: { text: " Si tenía más tiempo, eh, me quedo aquí. ", duration: 4.2 } });
    const guard = memorySpendGuard(1);
    const tr = openaiTranscriber({ provider: "groq", apiKey: "gsk-test", baseUrl: GROQ_BASE, model: "whisper-large-v3-turbo", guard, limits, fetch });
    expect(await tr.transcribe({ attemptId, audio, audioType: "audio/webm;codecs=opus", card })).toBe("Si tenía más tiempo, eh, me quedo aquí.");
    expect(sent[0].url).toBe("https://api.groq.com/openai/v1/audio/transcriptions");
    expect(sent[0].headers.authorization).toBe("Bearer gsk-test");
    const form = sent[0].body as FormData;
    expect(form.get("model")).toBe("whisper-large-v3-turbo");
    expect(form.get("language")).toBe("es");
    expect(form.get("response_format")).toBe("verbose_json");
    expect((form.get("file") as File).name).toBe("answer.webm");
    expect(String(form.get("prompt"))).not.toContain("tuviera");
    expect(guard.log[0]).toMatchObject({ purpose: "transcribe", provider: "groq", audioSeconds: 4.2 });
  });

  it("leaves `language` off for gpt-transcribe (it takes `languages`)", async () => {
    const { fetch, sent } = recorder({ json: { text: "hola" } });
    await openaiTranscriber({ provider: "openai", apiKey: "sk-test", baseUrl: "https://api.openai.com/v1", model: "gpt-transcribe", guard: memorySpendGuard(1), limits, fetch })
      .transcribe({ attemptId, audio, audioType: "audio/mp4", card });
    const form = sent[0].body as FormData;
    expect(form.get("language")).toBeNull();
    expect(form.get("response_format")).toBe("json");
  });

  it("grades through chat completions with a strict JSON schema", async () => {
    const { fetch, sent } = recorder({ json: { choices: [{ message: { content: gradeJson() }, finish_reason: "stop" }], usage: { prompt_tokens: 950, completion_tokens: 260 } } });
    const guard = memorySpendGuard(1);
    const g = await openaiGrader({ provider: "openai", apiKey: "sk-test", baseUrl: "https://api.openai.com/v1", model: "gpt-5-nano", guard, limits, fetch })
      .grade({ transcript: "si tenía más tiempo", card });
    expect(g.correct).toBe(false);
    const body = JSON.parse(sent[0].body as string);
    expect(body.response_format.json_schema.strict).toBe(true);
    expect(body.max_completion_tokens).toBe(1200);
    expect(guard.log[0]).toMatchObject({ inputTokens: 950, outputTokens: 260 });
  });

  it("turns a refusal into a grader error", async () => {
    const { fetch } = recorder({ json: { choices: [{ message: { content: null, refusal: "no" }, finish_reason: "stop" }] } });
    await expect(openaiGrader({ provider: "openai", apiKey: "k", baseUrl: "https://x.test/v1", model: "m", guard: memorySpendGuard(1), limits, fetch })
      .grade({ transcript: "x", card })).rejects.toBeInstanceOf(GraderOutputError);
  });
});

describe("Anthropic", () => {
  it("asks Claude for schema-shaped output at low effort and records usage", async () => {
    let sentParams: any;
    const client = { messages: { create: async (p: unknown) => { sentParams = p; return { stop_reason: "end_turn", content: [{ type: "text", text: gradeJson() }], usage: { input_tokens: 980, output_tokens: 300 } }; } } };
    const guard = memorySpendGuard(1);
    const g = await anthropicGrader({ apiKey: "k", model: "claude-haiku-5-5", guard, limits, client: client as any }).grade({ transcript: "si tenía más tiempo", card });
    expect(g.checks).toHaveLength(card.items.length);
    expect(sentParams).toMatchObject({ model: "claude-haiku-5-5", max_tokens: 1200, output_config: { effort: "low", format: { type: "json_schema" } } });
    expect(guard.log[0]).toMatchObject({ provider: "anthropic", inputTokens: 980, outputTokens: 300 });
  });

  it("treats a refusal as a grader error", async () => {
    const client = { messages: { create: async () => ({ stop_reason: "refusal", content: [], usage: { input_tokens: 1, output_tokens: 0 } }) } };
    await expect(anthropicGrader({ apiKey: "k", model: "claude-haiku-5-5", guard: memorySpendGuard(1), limits, client: client as any }).grade({ transcript: "x", card }))
      .rejects.toThrow(/declined/);
  });
});

describe("guards", () => {
  it("makes no call once the day's budget is spent", async () => {
    const { fetch, sent } = recorder(geminiReply("hola"));
    const guard = memorySpendGuard(0);
    await expect(geminiTranscriber({ apiKey: "k", model: "gemini-2.5-flash-lite", guard, limits, fetch }).transcribe({ attemptId, audio, audioType: "audio/webm", card }))
      .rejects.toBeInstanceOf(BudgetExceededError);
    expect(sent).toHaveLength(0);
  });

  it("refuses an over-long clip before calling", async () => {
    const { fetch, sent } = recorder(geminiReply("hola"));
    await expect(geminiTranscriber({ apiKey: "k", model: "gemini-2.5-flash-lite", guard: memorySpendGuard(1), limits: { ...limits, maxAudioBytes: 4 }, fetch })
      .transcribe({ attemptId, audio, audioType: "audio/webm", card })).rejects.toBeInstanceOf(ClipTooLongError);
    expect(sent).toHaveLength(0);
  });

  it("explains auth failures without echoing the key", async () => {
    const { fetch } = recorder({ status: 401, json: { error: { message: "API key not valid" } } });
    const err = await geminiGrader({ apiKey: "secret-key-123", model: "gemini-2.5-flash-lite", guard: memorySpendGuard(1), limits, fetch }).grade({ transcript: "x", card }).catch((e) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err.message).toMatch(/HTTP 401.*Check the API key/);
    expect(err.message).not.toContain("secret-key-123");
  });
});

describe("providersFromEnv", () => {
  const guard = memorySpendGuard(1);

  it("defaults to the fake provider, which needs nothing", () => {
    expect(providersFromEnv({}).grader.name).toBe("fake@1");
  });

  it("AI_PROVIDER=gemini uses Gemini for both halves with one key", () => {
    const p = providersFromEnv({ AI_PROVIDER: "gemini", GEMINI_API_KEY: "k" }, { guard });
    expect([p.transcriber.name, p.grader.name]).toEqual(["gemini:gemini-2.5-flash-lite", "gemini:gemini-2.5-flash-lite"]);
    expect(p.audioGrader).toBeUndefined();
  });

  it("AI_PROVIDER=gemini-audio adds the one-call path", () => {
    const p = providersFromEnv({ AI_PROVIDER: "gemini-audio", GEMINI_API_KEY: "k", GEMINI_MODEL: "gemini-3.1-flash-lite" }, { guard });
    expect(p.audioGrader?.name).toBe("gemini-audio:gemini-3.1-flash-lite");
  });

  it("custom mixes halves: Groq Whisper listens, Claude grades", () => {
    const p = providersFromEnv({ AI_PROVIDER: "custom", TRANSCRIBE_PROVIDER: "groq", GRADE_PROVIDER: "anthropic", GROQ_API_KEY: "g", ANTHROPIC_API_KEY: "a" }, { guard });
    expect([p.transcriber.name, p.grader.name]).toEqual(["groq:whisper-large-v3-turbo", "anthropic:claude-haiku-5-5"]);
  });

  it("names the missing env var", () => {
    expect(() => providersFromEnv({ AI_PROVIDER: "gemini" }, { guard })).toThrow(/GEMINI_API_KEY/);
    expect(() => providersFromEnv({ AI_PROVIDER: "custom", TRANSCRIBE_PROVIDER: "groq", GROQ_API_KEY: "g" }, { guard })).toThrow(/GRADE_PROVIDER/);
    expect(() => providersFromEnv({ AI_PROVIDER: "openai" }, { guard })).toThrow(ProviderConfigError);
    expect(() => providersFromEnv({ AI_PROVIDER: "custom", TRANSCRIBE_PROVIDER: "groq", GRADE_PROVIDER: "groq", GROQ_API_KEY: "g" }, { guard })).toThrow(/GRADE_MODEL/);
  });

  it("refuses to build a paid provider without a spend guard", () => {
    expect(() => providersFromEnv({ AI_PROVIDER: "gemini", GEMINI_API_KEY: "k" })).toThrow(/spend guard/);
  });
});
