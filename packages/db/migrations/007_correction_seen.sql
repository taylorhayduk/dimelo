-- "Got it" on a correction card: the learner read the right answer after a miss.
-- It follows the grade (or an "I don't know"), so it's the one event kind allowed
-- after 'graded'. Once per attempt. A drill-planner can tell "missed and saw the
-- answer" from "missed and moved on", and time the retest from seen_at.
ALTER TABLE attempt_events DROP CONSTRAINT attempt_events_kind_check;
ALTER TABLE attempt_events ADD CONSTRAINT attempt_events_kind_check
  CHECK (kind IN ('run_started','transcribed','graded','failed','correction_seen'));
CREATE UNIQUE INDEX attempt_events_correction_seen_idx ON attempt_events (attempt_id) WHERE kind = 'correction_seen';
