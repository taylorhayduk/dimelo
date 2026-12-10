-- Lessons written by the buildLesson agent (a Render Workflows flow).
--
-- lessons is the request, written by the web service when you press "Build me a
-- lesson". lesson_results is what the agent made: the markdown lesson, or the
-- error, and the trace of every tool it chose to call. One result per lesson, so
-- a replayed run finds it there and writes nothing. Both are append-only, like
-- the rest of the app's records. Not part of the ledger: a lesson is advice made
-- from the facts, not a fact.
CREATE TABLE lessons (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     text NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX lessons_user_idx ON lessons (user_id, created_at DESC);

CREATE TABLE lesson_results (
  lesson_id     uuid PRIMARY KEY REFERENCES lessons(id) ON DELETE CASCADE,
  markdown      text,                  -- null when the run failed
  error         text,
  trace         jsonb NOT NULL DEFAULT '[]', -- [{ turn, tool, args, summary }]
  model         text NOT NULL,         -- 'fake@1' or the model id
  created_at    timestamptz NOT NULL DEFAULT now(),
  CHECK ((markdown IS NULL) <> (error IS NULL))
);

CREATE TRIGGER lessons_append_only BEFORE UPDATE OR DELETE ON lessons
  FOR EACH ROW EXECUTE FUNCTION append_only_guard();
CREATE TRIGGER lesson_results_append_only BEFORE UPDATE OR DELETE ON lesson_results
  FOR EACH ROW EXECUTE FUNCTION append_only_guard();
