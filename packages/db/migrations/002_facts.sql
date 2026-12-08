-- The append-only ledger. One row per (attempt, item, skill).
--
-- The ledger knows nothing about the subject being learned. Corpora (Spanish today)
-- are versioned JSON in packages/corpus, loaded in code, never stored here. item_id
-- holds a corpus id like 'es:vocab:casa:noun', and skill and error_tags are checked
-- against that corpus's corpus.json manifest in code before a row is written.
-- So there's no foreign key to a corpus table and no CHECK on skill, on purpose.
-- Design: docs/ledger-design.md.

CREATE TABLE facts (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id        text NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  attempt_id     uuid NOT NULL,          -- one answer -> one or more facts
  corpus         text NOT NULL,          -- 'es'; equals the prefix of item_id, kept for indexes
  item_id        text NOT NULL,          -- validated against the corpus in code, no FK
  skill          text NOT NULL,          -- validated against corpus.json skills in code, no CHECK
  correct        boolean NOT NULL,
  score          real CHECK (score IS NULL OR score BETWEEN 0 AND 1), -- optional partial credit; NULL means use correct
  error_tags     text[] NOT NULL DEFAULT '{}',  -- '<corpus>:<category>:<detail>'
  corpus_version integer NOT NULL,       -- which corpus version the grader saw
  source         text NOT NULL CHECK (source IN ('typed','spoken')),
  grader         text NOT NULL,          -- 'fake@1', 'manual', or a model id
  prompt         text,                   -- the prompt shown (moves to an attempts table later)
  answer         text,                   -- what was typed, or the transcript
  created_at     timestamptz NOT NULL DEFAULT now(),
  CHECK (item_id LIKE corpus || ':%')
);
CREATE INDEX facts_user_order_idx ON facts (user_id, created_at, id);
CREATE INDEX facts_user_item_idx  ON facts (user_id, item_id, skill);
CREATE INDEX facts_attempt_idx    ON facts (attempt_id);

-- Enforce append-only. UPDATE is always refused. DELETE is refused unless the
-- transaction opts in with: SET LOCAL dimelo.allow_ledger_delete = 'on'
-- (used by "reset my ledger" and by deleting a user).
CREATE FUNCTION facts_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'facts is append-only: UPDATE is not allowed';
  END IF;
  IF coalesce(current_setting('dimelo.allow_ledger_delete', true), 'off') <> 'on' THEN
    RAISE EXCEPTION 'facts is append-only: DELETE needs SET LOCAL dimelo.allow_ledger_delete = ''on''';
  END IF;
  RETURN OLD;
END $$;

CREATE TRIGGER facts_append_only
  BEFORE UPDATE OR DELETE ON facts
  FOR EACH ROW EXECUTE FUNCTION facts_guard();

CREATE TRIGGER facts_no_truncate
  BEFORE TRUNCATE ON facts
  FOR EACH STATEMENT EXECUTE FUNCTION facts_guard();
