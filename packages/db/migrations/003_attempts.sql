-- Answers waiting to be graded (and the record of how each was graded).
--
-- An attempt is the raw answer: the prompt the learner saw, what the grader should
-- check, and either typed text or a short audio clip. The web service inserts it and
-- starts the gradeAnswer flow with the attempt's id only (run arguments are capped
-- at 4 MB, and audio doesn't belong in run history). The flow transcribes, grades,
-- appends the resulting rows to `facts`, and marks the attempt graded.
--
-- Unlike `facts`, this table is mutable: status moves pending -> graded | failed.
-- The ledger stays the source of truth for what the learner knows; an attempt is
-- just the inbox, and the place the UI reads "3 still grading" from.
CREATE TABLE attempts (
  id           uuid PRIMARY KEY,
  user_id      text NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  kind         text NOT NULL CHECK (kind IN ('placement','practice')),
  card_id      text NOT NULL,          -- e.g. 'es:placement:07' or a corpus item id
  -- What the grader checks: { prompt, reference, level?, items: [{ itemId, skill, expect }] }.
  -- A snapshot, so a later corpus edit can't change how an old answer is graded.
  card         jsonb NOT NULL,
  source       text NOT NULL CHECK (source IN ('typed','spoken')),
  typed_answer text,
  audio        bytea,                  -- a few seconds of speech; object storage later
  audio_type   text,                   -- e.g. 'audio/webm;codecs=opus'
  transcript   text,
  status       text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','graded','failed')),
  correct      boolean,                -- every checked item right
  feedback     text,                   -- one plain-English line for the learner
  error        text,
  run_id       text,                   -- the gradeAnswer flow run, for the dashboard
  created_at   timestamptz NOT NULL DEFAULT now(),
  graded_at    timestamptz,
  CHECK ((source = 'typed') = (typed_answer IS NOT NULL)),
  CHECK (source = 'typed' OR audio IS NOT NULL)
);
CREATE INDEX attempts_user_idx ON attempts (user_id, created_at);
CREATE INDEX attempts_pending_idx ON attempts (user_id) WHERE status = 'pending';
