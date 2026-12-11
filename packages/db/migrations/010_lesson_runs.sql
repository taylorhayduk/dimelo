-- The workflow run behind each lesson, so the web service can ask Render how the
-- run is doing and show a failed or stuck run on the page instead of "writing"
-- forever. One row per lesson, written once when the flow starts.
CREATE TABLE lesson_runs (
  lesson_id   uuid PRIMARY KEY REFERENCES lessons(id) ON DELETE CASCADE,
  run_id      text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER lesson_runs_append_only BEFORE UPDATE OR DELETE ON lesson_runs
  FOR EACH ROW EXECUTE FUNCTION append_only_guard();
