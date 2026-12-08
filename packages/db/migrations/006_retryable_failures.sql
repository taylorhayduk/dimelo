-- A failed grading run is no longer final. The answer (and its audio) stays in
-- attempts, so it can be graded again: a new run_started event follows the
-- failure, and the attempt reads as pending until that run grades or fails.
-- Only 'graded' stays once-per-attempt, which is what keeps facts at most once.
DROP INDEX attempt_events_terminal_idx;
CREATE UNIQUE INDEX attempt_events_graded_idx ON attempt_events (attempt_id) WHERE kind = 'graded';
