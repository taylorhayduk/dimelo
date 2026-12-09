// Google Gemini over REST (generateContent), no SDK. One key (GEMINI_API_KEY)
// covers all three roles: blind transcriber, text grader, and the one-call
// audio grader. Docs: https://ai.google.dev/gemini-api/docs/audio and
// https://ai.google.dev/gemini-api/docs/generate-content/structured-output
import type { AttemptCard } from "@dimelo/db";
import { baseMime, request, type Fetch } from "./http.js";
import { GRADE_INSTRUCTIONS, gradeRequest, gradeSchema, GraderOutputError, LISTEN_AND_GRADE_INSTRUCTIONS, parseGrade, TRANSCRIBE_INSTRUCTIONS } from "./prompt.js";
import { checkClip, type Limits, type SpendGuard, type Usage } from "./spend.js";
import type { AudioGrader, Grade, Grader, Transcriber } from "./types.js";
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
