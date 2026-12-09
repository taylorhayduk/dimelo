-- What each paid model call cost, so the workflow can stop at a daily budget
-- (AI_DAILY_BUDGET_USD) instead of spending without limit. One row per call.
-- Not part of the ledger: rows can be deleted freely. No foreign key to attempts,
-- so resetting a learner's ledger doesn't erase what was spent.
CREATE TABLE ai_usage (
  id             bigserial PRIMARY KEY,
  created_at     timestamptz NOT NULL DEFAULT now(),
  attempt_id     uuid,
  purpose        text NOT NULL,          -- transcribe | grade | listen | write (card batches)
  provider       text NOT NULL,          -- gemini | openai | groq | anthropic
  model          text NOT NULL,
  input_tokens   integer,
  output_tokens  integer,
  audio_seconds  real,
  cost_usd       numeric(12, 6) NOT NULL
);
CREATE INDEX ai_usage_created_at ON ai_usage (created_at);
