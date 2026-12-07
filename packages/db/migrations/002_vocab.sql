-- Vocab corpus and the append-only ledger of vocab facts.

-- Seeded from packages/db/seed/vocab.json. Upserted by `npm run db:seed`.
CREATE TABLE vocab_items (
  id               text PRIMARY KEY,              -- e.g. 'vocab.casa'
  spanish          text NOT NULL,
  english          text NOT NULL,
  pos              text NOT NULL CHECK (pos IN ('verb','noun','adjective','adverb','conjunction','preposition')),
  priority         integer NOT NULL CHECK (priority BETWEEN 0 AND 100),
  prerequisite_ids text[] NOT NULL DEFAULT '{}',
  corpus_version   integer NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now()
);

-- One row per time a user used a word, correctly or not.
-- Immutable: never updated. Deleted only by an explicit ledger reset (see trigger).
CREATE TABLE vocab_facts (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id       text NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  vocab_item_id text NOT NULL REFERENCES vocab_items(id),
  correct       boolean NOT NULL,
  source        text NOT NULL CHECK (source IN ('typed','spoken')),
  attempt_id    uuid,          -- groups facts from one answer (one answer can use several words)
  prompt        text,          -- the English prompt shown
  answer        text,          -- what the user typed, or the transcript
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX vocab_facts_user_time_idx ON vocab_facts (user_id, created_at, id);
CREATE INDEX vocab_facts_user_item_idx ON vocab_facts (user_id, vocab_item_id);

-- Enforce append-only. UPDATE is always refused. DELETE is refused unless the
-- transaction opts in with: SET LOCAL dimelo.allow_ledger_delete = 'on'
-- (used by "reset my ledger" and by deleting a user).
CREATE FUNCTION vocab_facts_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'vocab_facts is append-only: UPDATE is not allowed';
  END IF;
  IF coalesce(current_setting('dimelo.allow_ledger_delete', true), 'off') <> 'on' THEN
    RAISE EXCEPTION 'vocab_facts is append-only: DELETE needs SET LOCAL dimelo.allow_ledger_delete = ''on''';
  END IF;
  RETURN OLD;
END $$;

CREATE TRIGGER vocab_facts_append_only
  BEFORE UPDATE OR DELETE ON vocab_facts
  FOR EACH ROW EXECUTE FUNCTION vocab_facts_guard();

CREATE TRIGGER vocab_facts_no_truncate
  BEFORE TRUNCATE ON vocab_facts
  FOR EACH STATEMENT EXECUTE FUNCTION vocab_facts_guard();
