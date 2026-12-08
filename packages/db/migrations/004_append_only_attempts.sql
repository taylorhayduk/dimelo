-- Make attempts append-only, and give the ledger what an AI drill-planner needs.
-- Design and worked examples: docs/ledger-ai-ready.md.
--
-- 1. attempts becomes immutable: the answer as given (card snapshot, typed text or
--    audio) plus how it was given (outcome, latency, hint). Everything that happens
--    to it afterwards is a row in attempt_events: run_started, transcribed, graded,
--    failed. Status is derived: the terminal event's kind, else 'pending'.
-- 2. facts gain six nullable columns that say what was said versus what was right,
--    and which word in the answer a fact is about (slot), so word x grammar
--    crossings like "comer in the imperfect" can be queried.

-- ---- attempt_events ----------------------------------------------------------
CREATE TABLE attempt_events (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  attempt_id  uuid NOT NULL REFERENCES attempts(id) ON DELETE CASCADE,
  kind        text NOT NULL CHECK (kind IN ('run_started','transcribed','graded','failed')),
  run_id      text,                  -- run_started: the gradeAnswer flow run, for the dashboard
  transcript  text,                  -- transcribed
  correct     boolean,               -- graded: every checked item right
  feedback    text,                  -- graded: one plain-English line for the learner
  grader      text,                  -- graded: 'fake@1', 'model@prompt-version'
  error       text,                  -- failed
  created_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (kind <> 'run_started' OR run_id IS NOT NULL),
  CHECK (kind <> 'transcribed' OR transcript IS NOT NULL),
  CHECK (kind <> 'graded' OR (correct IS NOT NULL AND feedback IS NOT NULL)),
  CHECK (kind <> 'failed' OR error IS NOT NULL)
);
-- At most one terminal event per attempt: the at-most-once guarantee for facts.
-- recordGrade inserts 'graded' and the facts in one transaction; a replay hits this.
CREATE UNIQUE INDEX attempt_events_terminal_idx ON attempt_events (attempt_id) WHERE kind IN ('graded','failed');
CREATE INDEX attempt_events_attempt_idx ON attempt_events (attempt_id, id);

-- Carry over anything 003 already recorded, oldest first.
INSERT INTO attempt_events (attempt_id, kind, run_id, created_at)
  SELECT id, 'run_started', run_id, created_at FROM attempts WHERE run_id IS NOT NULL;
INSERT INTO attempt_events (attempt_id, kind, transcript, created_at)
  SELECT id, 'transcribed', transcript, created_at FROM attempts WHERE transcript IS NOT NULL;
INSERT INTO attempt_events (attempt_id, kind, correct, feedback, created_at)
  SELECT id, 'graded', coalesce(correct, false), coalesce(feedback, ''), coalesce(graded_at, created_at)
    FROM attempts WHERE status = 'graded';
INSERT INTO attempt_events (attempt_id, kind, error, created_at)
  SELECT id, 'failed', coalesce(error, 'unknown'), coalesce(graded_at, created_at)
    FROM attempts WHERE status = 'failed';

-- ---- attempts: drop the mutable columns, add how the answer was given ----------
DROP INDEX attempts_pending_idx;
ALTER TABLE attempts
  DROP COLUMN transcript,
  DROP COLUMN status,
  DROP COLUMN correct,
  DROP COLUMN feedback,
  DROP COLUMN error,
  DROP COLUMN run_id,
  DROP COLUMN graded_at,
  ADD COLUMN outcome        text NOT NULL DEFAULT 'answered'
                            CHECK (outcome IN ('answered','dont_know','skipped','timeout')),
  ADD COLUMN latency_ms     integer CHECK (latency_ms IS NULL OR latency_ms >= 0), -- card shown -> answer started
  ADD COLUMN hint_used      boolean NOT NULL DEFAULT false,
  ADD COLUMN shown_at       timestamptz,          -- when the card appeared
  ADD COLUMN corpus_version integer;              -- the corpus version the card was built from
-- An answered attempt has text or audio; "I don't know" or a skip may have neither.
ALTER TABLE attempts DROP CONSTRAINT attempts_check, DROP CONSTRAINT attempts_check1;
ALTER TABLE attempts
  ADD CONSTRAINT attempts_typed_only CHECK (source = 'typed' OR typed_answer IS NULL),
  ADD CONSTRAINT attempts_typed_text CHECK (source <> 'typed' OR outcome <> 'answered' OR typed_answer IS NOT NULL),
  ADD CONSTRAINT attempts_spoken_audio CHECK (source <> 'spoken' OR outcome <> 'answered' OR audio IS NOT NULL);

-- ---- facts: what was said vs. what was right, per word -------------------------
ALTER TABLE facts
  ADD COLUMN slot          smallint CHECK (slot IS NULL OR slot >= 0), -- facts about one word/span of an answer share a slot
  ADD COLUMN expected      text,       -- the form that was right here: 'comía'
  ADD COLUMN produced      text,       -- the form the learner gave: 'comí' (NULL: omitted or didn't know)
  ADD COLUMN features      jsonb CHECK (features IS NULL OR jsonb_typeof(features) = 'object'), -- Universal Dependencies features of the expected form: {"Tense":"Imp","Person":"1"}
  ADD COLUMN confused_with text,       -- the item id used instead: 'es:vocab:conocer:verb' (validated in code)
  ADD COLUMN confidence    real CHECK (confidence IS NULL OR confidence BETWEEN 0 AND 1); -- grader/STT confidence in this fact
CREATE INDEX facts_attempt_slot_idx ON facts (attempt_id, slot) WHERE slot IS NOT NULL;

-- ---- append-only, for attempts and attempt_events -------------------------------
-- Same rule as facts: UPDATE never, DELETE only with SET LOCAL dimelo.allow_ledger_delete = 'on'
-- ("reset my ledger" and deleting a user). ON DELETE CASCADE from "user" runs inside
-- the user delete, which opts in the same way.
CREATE FUNCTION append_only_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION '% is append-only: UPDATE is not allowed', TG_TABLE_NAME;
  END IF;
  IF coalesce(current_setting('dimelo.allow_ledger_delete', true), 'off') <> 'on' THEN
    RAISE EXCEPTION '% is append-only: DELETE needs SET LOCAL dimelo.allow_ledger_delete = ''on''', TG_TABLE_NAME;
  END IF;
  RETURN OLD;
END $$;

CREATE TRIGGER attempts_append_only BEFORE UPDATE OR DELETE ON attempts
  FOR EACH ROW EXECUTE FUNCTION append_only_guard();
CREATE TRIGGER attempts_no_truncate BEFORE TRUNCATE ON attempts
  FOR EACH STATEMENT EXECUTE FUNCTION append_only_guard();
CREATE TRIGGER attempt_events_append_only BEFORE UPDATE OR DELETE ON attempt_events
  FOR EACH ROW EXECUTE FUNCTION append_only_guard();
CREATE TRIGGER attempt_events_no_truncate BEFORE TRUNCATE ON attempt_events
  FOR EACH STATEMENT EXECUTE FUNCTION append_only_guard();
