-- Practice rounds and the cards written for them.
--
-- A round is the plan: the learner's settings (direction, focus, drill) and one
-- card spec per position (the items to test, direction, length), made by
-- planRound in @dimelo/fold. A card is what a writer made for one position: the
-- prompt, the answer and the items each answer is checked for. Single-word cards
-- are written by the web service at once; phrases and sentences by the
-- generateCards workflow task, in a batch. An attempt at a written card names the
-- card's id as card_id and snapshots the card, as for any other card.
--
-- Not part of the ledger: what you know is still only in facts. But like the rest,
-- append-only: a card is never edited, and one position gets one card (a replayed
-- task run finds it there and writes nothing).
CREATE TABLE rounds (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     text NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  settings    jsonb NOT NULL,          -- { direction, focus, drill?, size, learnerLevel? }
  specs       jsonb NOT NULL,          -- CardSpec[]
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX rounds_user_idx ON rounds (user_id, created_at DESC);

CREATE TABLE cards (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  round_id    uuid NOT NULL REFERENCES rounds(id) ON DELETE CASCADE,
  user_id     text NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  position    integer NOT NULL CHECK (position >= 0),
  card        jsonb NOT NULL,          -- { direction, length, prompt, reference, hint?, writer, why, items }
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (round_id, position)
);

CREATE TRIGGER rounds_append_only BEFORE UPDATE OR DELETE ON rounds
  FOR EACH ROW EXECUTE FUNCTION append_only_guard();
CREATE TRIGGER cards_append_only BEFORE UPDATE OR DELETE ON cards
  FOR EACH ROW EXECUTE FUNCTION append_only_guard();
