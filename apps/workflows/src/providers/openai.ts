// OpenAI-compatible REST APIs, no SDK: OpenAI itself and Groq (same endpoints
// under https://api.groq.com/openai/v1). Speech to text via /audio/transcriptions,
// grading via /chat/completions with a strict JSON schema.
// Docs: https://developers.openai.com/api/docs/guides/speech-to-text,
// https://console.groq.com/docs/speech-to-text
import { fileNameFor, baseMime, request, type Fetch } from "./http.js";
import { GRADE_INSTRUCTIONS, gradeRequest, gradeSchema, GraderOutputError, parseGrade, TRANSCRIBE_STYLE_PROMPT } from "./prompt.js";
import { checkClip, estimateSeconds, type Limits, type SpendGuard } from "./spend.js";
import type { Grader, Transcriber } from "./types.js";
import { parseCards, writeInBatches, writeRequest, writeSchema, WRITE_INSTRUCTIONS, type CardWriter } from "./cards.js";

export const OPENAI_BASE = "https://api.openai.com/v1";
export const GROQ_BASE = "https://api.groq.com/openai/v1";

export type OpenAIConfig = {
  /** "openai" or "groq": used in names, errors and the spend log. */
  provider: string;
  apiKey: string;
  baseUrl: string;
  model: string;
  guard: SpendGuard;
  limits: Limits;
  fetch?: Fetch;
};

type TranscriptionReply = { text?: string; duration?: number; usage?: { type?: string; seconds?: number; input_tokens?: number; output_tokens?: number } };

/**
 * Blind transcription. The prompt shows a hesitant learner with mistakes left in,
 * which steers Whisper-family models toward verbatim output; it never includes the card.
 */
export function openaiTranscriber(cfg: OpenAIConfig): Transcriber {
  // gpt-transcribe takes `languages` instead of `language`; leave both off for it and let the Spanish prompt steer.
  const whisper = cfg.model.includes("whisper");
  return {
    name: `${cfg.provider}:${cfg.model}`,
    async transcribe({ attemptId, audio, audioType }) {
      checkClip(audio, cfg.limits);
      await cfg.guard.check();
      const form = new FormData();
      form.append("file", new Blob([new Uint8Array(audio)], { type: baseMime(audioType) }), fileNameFor(audioType));
      form.append("model", cfg.model);
      form.append("prompt", TRANSCRIBE_STYLE_PROMPT);
      form.append("response_format", whisper ? "verbose_json" : "json");
      if (whisper) {
        form.append("language", "es");
        form.append("temperature", "0");
      }
      const reply = (await request(cfg.provider, `${cfg.baseUrl.replace(/\/$/, "")}/audio/transcriptions`, {
        headers: { authorization: `Bearer ${cfg.apiKey}` },
        body: form,
      }, { fetch: cfg.fetch })) as TranscriptionReply;
      const audioSeconds = reply.duration ?? reply.usage?.seconds ?? estimateSeconds(audio.length);
      await cfg.guard.record({ attemptId, purpose: "transcribe", provider: cfg.provider, model: cfg.model, audioSeconds });
      if (typeof reply.text !== "string") throw new GraderOutputError(`${cfg.provider}: transcription reply has no text.`);
      return reply.text.trim();
    },
  };
}

type ChatReply = {
  choices?: { message?: { content?: string | null; refusal?: string | null }; finish_reason?: string }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number };
};

export function openaiGrader(cfg: OpenAIConfig): Grader {
  return {
    name: `${cfg.provider}:${cfg.model}`,
    async grade({ transcript, card }) {
      await cfg.guard.check();
      const reply = (await request(cfg.provider, `${cfg.baseUrl.replace(/\/$/, "")}/chat/completions`, {
        headers: { "content-type": "application/json", authorization: `Bearer ${cfg.apiKey}` },
        body: JSON.stringify({
          model: cfg.model,
          messages: [{ role: "system", content: GRADE_INSTRUCTIONS }, { role: "user", content: gradeRequest(card, transcript) }],
          response_format: { type: "json_schema", json_schema: { name: "grade", strict: true, schema: gradeSchema(card) } },
          max_completion_tokens: cfg.limits.maxOutputTokens,
        }),
      }, { fetch: cfg.fetch })) as ChatReply;
      await cfg.guard.record({
        purpose: "grade", provider: cfg.provider, model: cfg.model,
        inputTokens: reply.usage?.prompt_tokens, outputTokens: reply.usage?.completion_tokens,
      });
      const choice = reply.choices?.[0];
      if (choice?.message?.refusal) throw new GraderOutputError(`${cfg.provider} refused: ${choice.message.refusal}`);
      if (choice?.finish_reason === "length") throw new GraderOutputError(`${cfg.provider} hit the ${cfg.limits.maxOutputTokens}-token cap (AI_MAX_OUTPUT_TOKENS).`);
      const { transcript: _ignored, ...grade } = parseGrade(choice?.message?.content ?? "", card);
      return grade;
    },
  };
}

/** Phrase and sentence cards through chat completions with a strict JSON schema. */
export function openaiCardWriter(cfg: OpenAIConfig): CardWriter {
  return {
    name: `${cfg.provider}:${cfg.model}`,
    async write(specs, opts = {}) {
      return writeInBatches(specs, async (batch) => {
        await cfg.guard.check();
        const reply = (await request(cfg.provider, `${cfg.baseUrl.replace(/\/$/, "")}/chat/completions`, {
          headers: { "content-type": "application/json", authorization: `Bearer ${cfg.apiKey}` },
          body: JSON.stringify({
            model: cfg.model,
            messages: [{ role: "system", content: WRITE_INSTRUCTIONS }, { role: "user", content: writeRequest(batch, opts.learnerLevel) }],
            response_format: { type: "json_schema", json_schema: { name: "cards", strict: true, schema: writeSchema(batch) } },
            max_completion_tokens: cfg.limits.maxOutputTokens,
          }),
        }, { fetch: cfg.fetch })) as ChatReply;
        await cfg.guard.record({
          purpose: "write", provider: cfg.provider, model: cfg.model,
          inputTokens: reply.usage?.prompt_tokens, outputTokens: reply.usage?.completion_tokens,
        });
        const choice = reply.choices?.[0];
        if (choice?.message?.refusal) throw new GraderOutputError(`${cfg.provider} refused: ${choice.message.refusal}`);
        if (choice?.finish_reason === "length") throw new GraderOutputError(`${cfg.provider} hit the ${cfg.limits.maxOutputTokens}-token cap (AI_MAX_OUTPUT_TOKENS).`);
        return parseCards(choice?.message?.content ?? "", batch);
      });
    },
  };
}
