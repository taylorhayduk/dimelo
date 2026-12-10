// Which AI provider grades answers, chosen by env var. AI_PROVIDER=fake (the
// default) needs no keys, so a fresh fork deploys and runs for free. Real
// providers are two halves, a blind transcriber and a text grader, that can be
// mixed; see docs/providers.md for the comparison and costs.
//
//   AI_PROVIDER=fake          simulated transcripts and grades (default)
//   AI_PROVIDER=gemini        Gemini transcribes blind, then Gemini grades (one key)
//   AI_PROVIDER=gemini-audio  one Gemini call per spoken answer: audio in, grade out
//   AI_PROVIDER=custom        TRANSCRIBE_PROVIDER + GRADE_PROVIDER, mixed freely
import { fakeProviders } from "./fake.js";
import { geminiAudioGrader, geminiCardWriter, geminiGrader, geminiLessonModel, geminiSearch, geminiTranscriber, type GeminiConfig } from "./gemini.js";
import { fakeLessonModel, fakeSearch, type LessonModel, type WebSearch } from "../agent.js";
import type { CardWriter } from "./cards.js";
import type { Fetch } from "./http.js";
import { GROQ_BASE, OPENAI_BASE, openaiCardWriter, openaiGrader, openaiTranscriber } from "./openai.js";
import { limitsFromEnv, type SpendGuard } from "./spend.js";
import type { Grader, Providers, Transcriber } from "./types.js";

export type { AudioGrader, Check, Grade, Grader, Providers, Transcriber } from "./types.js";
export { fakeGrader, fakeProviders, fakeTranscriber } from "./fake.js";
export { fakeCardWriter, parseCards, writeRequest, writeSchema, WRITE_BATCH, type CardWriter, type WriteSpec } from "./cards.js";
export { budgetFromEnv, memorySpendGuard, pgSpendGuard, type SpendGuard } from "./spend.js";

export const TRANSCRIBE_PROVIDERS = ["gemini", "openai", "groq"] as const;
export const GRADE_PROVIDERS = ["gemini", "openai", "groq"] as const;

const DEFAULT_MODELS = {
  // gemini-2.5-flash-lite is closed to new API keys (HTTP 404 since late 2026).
  gemini: "gemini-3.5-flash-lite",
  transcribe: { openai: "gpt-transcribe", groq: "whisper-large-v3-turbo" } as Record<string, string>,
  grade: { openai: "gpt-5-nano" } as Record<string, string>,
};

/** A setting is wrong or missing. The message says which env var to fix. */
export class ProviderConfigError extends Error {}

export type ProviderDeps = {
  /** Required for any real provider: every paid call goes through it. */
  guard?: SpendGuard;
  /** Tests inject a recorded-response fetch here. */
  fetch?: Fetch;
};

export function providersFromEnv(env: NodeJS.ProcessEnv = process.env, deps: ProviderDeps = {}): Providers {
  const mode = env.AI_PROVIDER?.trim() || "fake";
  if (mode === "fake") return fakeProviders();
  if (!["gemini", "gemini-audio", "custom"].includes(mode)) {
    throw new ProviderConfigError(`AI_PROVIDER=${mode} isn't one of fake, gemini, gemini-audio, custom.`);
  }
  if (!deps.guard) throw new ProviderConfigError("Real AI providers need a spend guard (internal error: pass deps.guard).");
  const guard = deps.guard;
  const limits = limitsFromEnv(env);

  const key = (name: string, forWhat: string) => {
    const v = env[name]?.trim();
    if (!v) throw new ProviderConfigError(`${forWhat} needs ${name}. Set it in the env group, or use AI_PROVIDER=fake.`);
    return v;
  };
  const gemini = (): GeminiConfig => ({
    apiKey: key("GEMINI_API_KEY", `AI_PROVIDER=${mode}`), model: env.GEMINI_MODEL?.trim() || DEFAULT_MODELS.gemini,
    baseUrl: env.GEMINI_BASE_URL, guard, limits, fetch: deps.fetch,
  });
  const openaiLike = (provider: "openai" | "groq", model: string) => ({
    provider, model, guard, limits, fetch: deps.fetch,
    apiKey: key(provider === "openai" ? "OPENAI_API_KEY" : "GROQ_API_KEY", `${provider}`),
    baseUrl: provider === "openai" ? env.OPENAI_BASE_URL || OPENAI_BASE : env.GROQ_BASE_URL || GROQ_BASE,
  });

  const defaults = mode === "custom" ? {} : { transcribe: "gemini", grade: "gemini" };
  const t = env.TRANSCRIBE_PROVIDER?.trim() || defaults.transcribe;
  const g = env.GRADE_PROVIDER?.trim() || defaults.grade;
  if (!t || !(TRANSCRIBE_PROVIDERS as readonly string[]).includes(t)) {
    throw new ProviderConfigError(`TRANSCRIBE_PROVIDER=${t ?? "(unset)"} isn't one of ${TRANSCRIBE_PROVIDERS.join(", ")}.`);
  }
  if (!g || !(GRADE_PROVIDERS as readonly string[]).includes(g)) {
    throw new ProviderConfigError(`GRADE_PROVIDER=${g ?? "(unset)"} isn't one of ${GRADE_PROVIDERS.join(", ")}.`);
  }

  let transcriber: Transcriber;
  if (t === "gemini") transcriber = geminiTranscriber(gemini());
  else transcriber = openaiTranscriber(openaiLike(t as "openai" | "groq", env.TRANSCRIBE_MODEL?.trim() || DEFAULT_MODELS.transcribe[t]));

  // The card writer uses the grader's provider and model: one text model to configure.
  let grader: Grader;
  let writer: CardWriter;
  if (g === "gemini") {
    grader = geminiGrader(gemini());
    writer = geminiCardWriter(gemini());
  } else {
    const model = env.GRADE_MODEL?.trim() || DEFAULT_MODELS.grade[g];
    if (!model) throw new ProviderConfigError(`GRADE_PROVIDER=${g} needs GRADE_MODEL (a model that supports JSON schema output).`);
    grader = openaiGrader(openaiLike(g as "openai" | "groq", model));
    writer = openaiCardWriter(openaiLike(g as "openai" | "groq", model));
  }

  return mode === "gemini-audio" ? { transcriber, grader, writer, audioGrader: geminiAudioGrader(gemini()) } : { transcriber, grader, writer };
}

/**
 * The lesson agent's model and search. Gemini only (function calling plus Google
 * Search grounding behind one key); keyless, a scripted agent and no web.
 * AI_LESSON_MAX_OUTPUT_TOKENS caps each turn (default 2400: the final turn writes
 * the whole lesson, which is longer than a grade).
 */
export function lessonAgentFromEnv(env: NodeJS.ProcessEnv = process.env, deps: ProviderDeps = {}): { model: LessonModel; search: WebSearch } {
  const mode = env.AI_PROVIDER?.trim() || "fake";
  if (mode === "fake") return { model: fakeLessonModel(), search: fakeSearch };
  if (!deps.guard) throw new ProviderConfigError("Real AI providers need a spend guard (internal error: pass deps.guard).");
  const apiKey = env.GEMINI_API_KEY?.trim();
  if (!apiKey) throw new ProviderConfigError(`The lesson agent uses Gemini: set GEMINI_API_KEY on the workflow service, or use AI_PROVIDER=fake.`);
  const cfg: GeminiConfig = {
    apiKey, model: env.GEMINI_MODEL?.trim() || DEFAULT_MODELS.gemini, baseUrl: env.GEMINI_BASE_URL,
    guard: deps.guard, limits: limitsFromEnv(env), fetch: deps.fetch,
  };
  const n = Number(env.AI_LESSON_MAX_OUTPUT_TOKENS);
  return { model: geminiLessonModel(cfg, Number.isInteger(n) && n > 0 ? n : 2400), search: geminiSearch(cfg) };
}
