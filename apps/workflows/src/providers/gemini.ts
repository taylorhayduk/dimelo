// Google Gemini over REST (generateContent), no SDK. One key (GEMINI_API_KEY)
// covers all three roles: blind transcriber, text grader, and the one-call
// audio grader. Docs: https://ai.google.dev/gemini-api/docs/audio and
// https://ai.google.dev/gemini-api/docs/generate-content/structured-output
import type { AttemptCard } from "@dimelo/db";
import { baseMime, request, type Fetch } from "./http.js";
import { GRADE_INSTRUCTIONS, gradeRequest, gradeSchema, GraderOutputError, LISTEN_AND_GRADE_INSTRUCTIONS, parseGrade, TRANSCRIBE_INSTRUCTIONS } from "./prompt.js";
import { checkClip, type Limits, type SpendGuard, type Usage } from "./spend.js";
import type { AudioGrader, Grade, Grader, Transcriber } from "./types.js";
import type { AgentMessage, LessonModel, WebSearch } from "../agent.js";
import { parseCards, writeInBatches, writeRequest, writeSchema, WRITE_INSTRUCTIONS, type CardWriter } from "./cards.js";

export type GeminiConfig = {
  apiKey: string;
  model: string;
  baseUrl?: string;
  guard: SpendGuard;
  limits: Limits;
  fetch?: Fetch;
};

type Part = { text: string } | { inline_data: { mime_type: string; data: string } };

type GeminiReply = {
  candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] }; finishReason?: string }[];
  promptFeedback?: { blockReason?: string };
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    thoughtsTokenCount?: number;
    promptTokensDetails?: { modality?: string; tokenCount?: number }[];
  };
};

async function generate(
  cfg: GeminiConfig,
  call: { purpose: Usage["purpose"]; attemptId?: string; system: string; parts: Part[]; schema?: object },
): Promise<string> {
  await cfg.guard.check();
  const gemini3 = cfg.model.startsWith("gemini-3");
  const generationConfig: Record<string, unknown> = { maxOutputTokens: cfg.limits.maxOutputTokens };
  // Gemini 3 is tuned for the default temperature and thinks by default; keep its thinking low.
  if (gemini3) generationConfig.thinkingConfig = { thinkingLevel: "low" };
  else generationConfig.temperature = 0;
  if (call.schema) {
    generationConfig.responseMimeType = "application/json";
    generationConfig.responseJsonSchema = call.schema;
  }
  const base = (cfg.baseUrl ?? "https://generativelanguage.googleapis.com/v1beta").replace(/\/$/, "");
  const reply = (await request("Gemini", `${base}/models/${encodeURIComponent(cfg.model)}:generateContent`, {
    headers: { "content-type": "application/json", "x-goog-api-key": cfg.apiKey },
    body: JSON.stringify({ systemInstruction: { parts: [{ text: call.system }] }, contents: [{ role: "user", parts: call.parts }], generationConfig }),
  }, { fetch: cfg.fetch })) as GeminiReply;

  const u = reply.usageMetadata ?? {};
  const audioTokens = (u.promptTokensDetails ?? []).filter((d) => d.modality === "AUDIO").reduce((s, d) => s + (d.tokenCount ?? 0), 0);
  await cfg.guard.record({
    attemptId: call.attemptId, purpose: call.purpose, provider: "gemini", model: cfg.model,
    audioTokens, inputTokens: Math.max((u.promptTokenCount ?? 0) - audioTokens, 0),
    outputTokens: (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0),
  });

  if (reply.promptFeedback?.blockReason) throw new GraderOutputError(`Gemini blocked the request (${reply.promptFeedback.blockReason}).`);
  const cand = reply.candidates?.[0];
  if (cand?.finishReason === "MAX_TOKENS") throw new GraderOutputError(`Gemini hit the ${cfg.limits.maxOutputTokens}-token cap (AI_MAX_OUTPUT_TOKENS).`);
  if (cand?.finishReason && cand.finishReason !== "STOP") throw new GraderOutputError(`Gemini stopped early (${cand.finishReason}).`);
  return (cand?.content?.parts ?? []).filter((p) => !p.thought).map((p) => p.text ?? "").join("");
}

function audioPart(audio: Buffer, audioType: string): Part {
  return { inline_data: { mime_type: baseMime(audioType), data: audio.toString("base64") } };
}

/** Blind, verbatim transcription: the model hears the clip and never sees the card. */
export function geminiTranscriber(cfg: GeminiConfig): Transcriber {
  return {
    name: `gemini:${cfg.model}`,
    async transcribe({ attemptId, audio, audioType }) {
      checkClip(audio, cfg.limits);
      const text = await generate(cfg, {
        purpose: "transcribe", attemptId, system: TRANSCRIBE_INSTRUCTIONS,
        parts: [audioPart(audio, audioType), { text: "Transcribe this recording exactly as spoken." }],
      });
      return text.trim().replace(/^["“]|["”]$/g, "").trim();
    },
  };
}

export function geminiGrader(cfg: GeminiConfig): Grader {
  return {
    name: `gemini:${cfg.model}`,
    async grade({ transcript, card }) {
      const text = await generate(cfg, { purpose: "grade", system: GRADE_INSTRUCTIONS, parts: [{ text: gradeRequest(card, transcript) }], schema: gradeSchema(card) });
      const { transcript: _ignored, ...grade } = parseGrade(text, card);
      return grade;
    },
  };
}

/** One call: audio plus card in, transcript plus grade out. Has reference bias; see docs/providers.md. */
export function geminiAudioGrader(cfg: GeminiConfig): AudioGrader {
  return {
    name: `gemini-audio:${cfg.model}`,
    async listen({ attemptId, audio, audioType, card }: { attemptId: string; audio: Buffer; audioType: string; card: AttemptCard }) {
      checkClip(audio, cfg.limits);
      const text = await generate(cfg, {
        purpose: "listen", attemptId, system: LISTEN_AND_GRADE_INSTRUCTIONS,
        parts: [audioPart(audio, audioType), { text: gradeRequest(card, "(write it yourself from the audio, in the transcript field)") }],
        schema: gradeSchema(card, true),
      });
      const { transcript, ...grade } = parseGrade(text, card);
      if (transcript === undefined) throw new GraderOutputError("Gemini's reply has no transcript.");
      return { transcript, grade: grade as Grade };
    },
  };
}

/** Phrase and sentence cards, a few specs per call, each card checked by validateCard. */
export function geminiCardWriter(cfg: GeminiConfig): CardWriter {
  return {
    name: `gemini:${cfg.model}`,
    async write(specs, opts = {}) {
      return writeInBatches(specs, async (batch) => {
        const text = await generate(cfg, { purpose: "write", system: WRITE_INSTRUCTIONS, parts: [{ text: writeRequest(batch, opts.learnerLevel) }], schema: writeSchema(batch) });
        return parseCards(text, batch);
      });
    },
  };
}

// ---- the lesson agent: function calling and Google Search grounding ----------
// Docs: https://ai.google.dev/gemini-api/docs/function-calling and
// https://ai.google.dev/gemini-api/docs/google-search

type Content = { role: "user" | "model"; parts: Record<string, unknown>[] };
type AgentReply = GeminiReply & {
  candidates?: { content?: Content; finishReason?: string; groundingMetadata?: { groundingChunks?: { web?: { uri?: string; title?: string } }[]; webSearchQueries?: string[] } }[];
};

/** One raw generateContent call under the spend guard. The agent's turns and searches use it. */
async function callGemini(cfg: GeminiConfig, purpose: Usage["purpose"], body: Record<string, unknown>, maxOutputTokens: number): Promise<AgentReply> {
  await cfg.guard.check();
  const generationConfig: Record<string, unknown> = { maxOutputTokens };
  if (cfg.model.startsWith("gemini-3")) generationConfig.thinkingConfig = { thinkingLevel: "low" };
  const base = (cfg.baseUrl ?? "https://generativelanguage.googleapis.com/v1beta").replace(/\/$/, "");
  const reply = (await request("Gemini", `${base}/models/${encodeURIComponent(cfg.model)}:generateContent`, {
    headers: { "content-type": "application/json", "x-goog-api-key": cfg.apiKey },
    body: JSON.stringify({ ...body, generationConfig }),
  }, { fetch: cfg.fetch })) as AgentReply;
  const u = reply.usageMetadata ?? {};
  const searches = reply.candidates?.[0]?.groundingMetadata?.webSearchQueries?.length ?? 0;
  await cfg.guard.record({
    purpose, provider: "gemini", model: cfg.model, inputTokens: u.promptTokenCount ?? 0,
    outputTokens: (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0), searches,
  });
  if (reply.promptFeedback?.blockReason) throw new GraderOutputError(`Gemini blocked the request (${reply.promptFeedback.blockReason}).`);
  const finish = reply.candidates?.[0]?.finishReason;
  if (finish === "MAX_TOKENS") throw new GraderOutputError(`Gemini hit the ${maxOutputTokens}-token cap (AI_LESSON_MAX_OUTPUT_TOKENS).`);
  if (finish && finish !== "STOP") throw new GraderOutputError(`Gemini stopped early (${finish}).`);
  return reply;
}

/** Our provider-neutral messages as Gemini contents. Model turns go back verbatim (thought signatures). */
export function toGeminiContents(messages: AgentMessage[]): Content[] {
  return messages.map((m): Content => {
    if (m.role === "user") return { role: "user", parts: [{ text: m.text }] };
    if (m.role === "tool") return { role: "user", parts: m.results.map((r) => ({ functionResponse: { name: r.name, response: { result: r.response } } })) };
    if (m.raw) return m.raw as Content;
    return { role: "model", parts: [...(m.text ? [{ text: m.text }] : []), ...(m.calls ?? []).map((c) => ({ functionCall: { name: c.name, args: c.args } }))] };
  });
}

/** The lesson agent's model: Gemini with function calling. Tools go off on the final turn. */
export function geminiLessonModel(cfg: GeminiConfig, maxOutputTokens: number): LessonModel {
  return {
    name: cfg.model,
    async next({ system, messages, tools, final }) {
      const reply = await callGemini(cfg, "lesson", {
        systemInstruction: { parts: [{ text: system }] },
        contents: toGeminiContents(messages),
        tools: [{ functionDeclarations: tools.map((t) => ({ name: t.name, description: t.description, parametersJsonSchema: t.parameters })) }],
        toolConfig: { functionCallingConfig: { mode: final ? "NONE" : "AUTO" } },
      }, maxOutputTokens);
      const content = reply.candidates?.[0]?.content ?? { role: "model", parts: [] };
      const parts = content.parts as { text?: string; thought?: boolean; functionCall?: { name: string; args?: Record<string, unknown> } }[];
      const calls = parts.filter((p) => p.functionCall).map((p) => ({ name: p.functionCall!.name, args: p.functionCall!.args ?? {} }));
      const text = parts.filter((p) => p.text && !p.thought).map((p) => p.text).join("");
      return { text: text || undefined, calls: calls.length ? calls : undefined, raw: { role: "model", parts: content.parts } };
    },
  };
}

/** webSearch for the agent: one Gemini call grounded with Google Search. */
export function geminiSearch(cfg: GeminiConfig): WebSearch {
  return {
    async search(query) {
      const reply = await callGemini(cfg, "search", {
        systemInstruction: { parts: [{ text: "Answer in at most 120 words of plain English, for a Spanish tutor writing a short lesson. Include one real example sentence in Spanish with its English if you can." }] },
        contents: [{ role: "user", parts: [{ text: query }] }],
        tools: [{ google_search: {} }],
      }, 1024);
      const cand = reply.candidates?.[0];
      const summary = ((cand?.content?.parts ?? []) as { text?: string; thought?: boolean }[]).filter((p) => p.text && !p.thought).map((p) => p.text).join("").trim();
      const seen = new Set<string>();
      const sources = (cand?.groundingMetadata?.groundingChunks ?? [])
        .map((c) => ({ title: c.web?.title ?? "", url: c.web?.uri ?? "" }))
        .filter((s) => /^https:\/\//.test(s.url) && !seen.has(s.url) && seen.add(s.url))
        .slice(0, 4);
      return { summary: summary.slice(0, 1200), sources };
    },
  };
}
