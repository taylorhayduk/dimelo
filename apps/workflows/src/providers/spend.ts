// Spend guard: every paid call checks today's total first and records its cost
// after. Over budget, grading fails fast with a clear message instead of spending.
// Prices are list prices checked 2026-12-08 (see docs/providers.md); they change,
// so treat totals as estimates. Unknown models are priced high on purpose.
import type pg from "pg";

/** USD per million tokens, or per minute of audio for speech-to-text models. */
export type Price = {
  inputPerM?: number;
  audioInputPerM?: number;
  outputPerM?: number;
  perMinute?: number;
  /** Billing minimum per request, in seconds (Groq bills at least 10 s). */
  minSeconds?: number;
};

export const PRICES: Record<string, Price> = {
  "gemini-2.5-flash-lite": { inputPerM: 0.1, audioInputPerM: 0.3, outputPerM: 0.4 },
  // 3.5 Flash-Lite: $0.30 in / $2.50 out (openrouter.ai listing); audio rate not published, priced high.
  "gemini-3.5-flash-lite": { inputPerM: 0.3, audioInputPerM: 1.0, outputPerM: 2.5 },
  "gemini-3.1-flash-lite": { inputPerM: 0.25, audioInputPerM: 0.5, outputPerM: 1.5 },
  "gemini-2.5-flash": { inputPerM: 0.3, audioInputPerM: 1.0, outputPerM: 2.5 },
  "gemini-3-flash-preview": { inputPerM: 0.5, audioInputPerM: 1.0, outputPerM: 3.0 },
  "gpt-5-nano": { inputPerM: 0.05, outputPerM: 0.4 },
  "gpt-transcribe": { perMinute: 0.0045 },
  "whisper-large-v3-turbo": { perMinute: 0.04 / 60, minSeconds: 10 },
  "whisper-large-v3": { perMinute: 0.111 / 60, minSeconds: 10 },
};

/** For a model not in the table: deliberately pessimistic, so the budget errs toward stopping. */
const UNKNOWN: Price = { inputPerM: 5, audioInputPerM: 10, outputPerM: 25, perMinute: 0.03 };

export function priceOf(model: string): Price {
  return PRICES[model] ?? UNKNOWN;
}

export type Usage = {
  attemptId?: string;
  purpose: "transcribe" | "grade" | "listen" | "write" | "lesson" | "search";
  provider: string;
  model: string;
  /** Text input tokens (not counting audio). */
  inputTokens?: number;
  audioTokens?: number;
  /** Output tokens, including any thinking/reasoning tokens. */
  outputTokens?: number;
  audioSeconds?: number;
  /** Google Search grounding queries billed on this call. */
  searches?: number;
};

/** Per grounded search query. Google's list price is lower; priced high on purpose, like UNKNOWN. */
export const SEARCH_USD = 0.035;

export function costOf(u: Usage): number {
  const p = priceOf(u.model);
  let usd = 0;
  usd += ((u.inputTokens ?? 0) * (p.inputPerM ?? 0)) / 1e6;
  usd += ((u.audioTokens ?? 0) * (p.audioInputPerM ?? p.inputPerM ?? 0)) / 1e6;
  usd += ((u.outputTokens ?? 0) * (p.outputPerM ?? 0)) / 1e6;
  usd += (u.searches ?? 0) * SEARCH_USD;
  if (p.perMinute && u.audioSeconds !== undefined) usd += (Math.max(u.audioSeconds, p.minSeconds ?? 0) / 60) * p.perMinute;
  return usd;
}

/**
 * Rough clip length from its size, for billing when a provider doesn't say.
 * Assumes 16 kbit/s, lower than browsers record at, so it over-estimates (errs toward the budget).
 */
export function estimateSeconds(bytes: number): number {
  return bytes / 2000;
}

export class BudgetExceededError extends Error {}

export interface SpendGuard {
  /** Throws BudgetExceededError if today's spend has reached the budget. */
  check(): Promise<void>;
  /** Record one call's cost. */
  record(u: Usage): Promise<void>;
}

function overBudget(spent: number, budget: number): BudgetExceededError {
  return new BudgetExceededError(
    budget <= 0
      ? "Real grading is switched off (AI_DAILY_BUDGET_USD=0)."
      : `Today's AI budget of $${budget.toFixed(2)} is used up ($${spent.toFixed(4)} spent). Grading resumes at midnight UTC, or raise AI_DAILY_BUDGET_USD.`,
  );
}

/**
 * Keeps the day's total in Postgres (table ai_usage), shared by every workflow
 * instance. Concurrent calls can each pass the check before any records, so the
 * budget can be overshot by a few calls' worth (fractions of a cent).
 */
export function pgSpendGuard(db: pg.Pool, budgetUsd: number): SpendGuard {
  return {
    async check() {
      if (budgetUsd <= 0) throw overBudget(0, budgetUsd);
      const { rows } = await db.query(
        "SELECT coalesce(sum(cost_usd), 0)::float8 AS spent FROM ai_usage WHERE created_at >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'",
      );
      if (rows[0].spent >= budgetUsd) throw overBudget(rows[0].spent, budgetUsd);
    },
    async record(u) {
      await db.query(
        `INSERT INTO ai_usage (attempt_id, purpose, provider, model, input_tokens, output_tokens, audio_seconds, cost_usd)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [u.attemptId ?? null, u.purpose, u.provider, u.model, (u.inputTokens ?? 0) + (u.audioTokens ?? 0) || null, u.outputTokens ?? null, u.audioSeconds ?? null, costOf(u)],
      );
    },
  };
}

/** In-process guard for tests and scripts. `log` holds every recorded call. */
export function memorySpendGuard(budgetUsd: number): SpendGuard & { log: Usage[]; spent(): number } {
  const log: Usage[] = [];
  const spent = () => log.reduce((sum, u) => sum + costOf(u), 0);
  return {
    log,
    spent,
    async check() {
      if (budgetUsd <= 0 || spent() >= budgetUsd) throw overBudget(spent(), budgetUsd);
    },
    async record(u) {
      log.push(u);
    },
  };
}

/** Per-call caps from the environment. */
export type Limits = { maxOutputTokens: number; maxAudioBytes: number };

export function limitsFromEnv(env: NodeJS.ProcessEnv = process.env): Limits {
  return {
    maxOutputTokens: positiveInt(env.AI_MAX_OUTPUT_TOKENS, 1200),
    maxAudioBytes: positiveInt(env.AI_MAX_AUDIO_BYTES, 1_000_000),
  };
}

export function budgetFromEnv(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env.AI_DAILY_BUDGET_USD ?? "1");
  return Number.isFinite(n) && n >= 0 ? n : 1;
}

function positiveInt(v: string | undefined, fallback: number): number {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

/** Thrown before any call when a clip is over AI_MAX_AUDIO_BYTES. */
export class ClipTooLongError extends Error {}

export function checkClip(audio: Buffer, limits: Limits): void {
  if (audio.length > limits.maxAudioBytes) {
    throw new ClipTooLongError(`Recording is ${audio.length} bytes, over the ${limits.maxAudioBytes}-byte limit (AI_MAX_AUDIO_BYTES). Keep answers short.`);
  }
}
