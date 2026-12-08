// The attempts table: answers waiting to be graded. See migrations/003_attempts.sql.
import type pg from "pg";

/** What the grader checks an answer against. A snapshot taken when the answer arrives. */
export type AttemptCard = {
  prompt: string;
  /** One correct answer, for feedback. */
  reference?: string;
  level?: string;
  /** Why this card was shown: "placement", or the scheduler's kind (review, learn, probe, grammar). */
  why?: string;
  items: { itemId: string; skill: string; expect: string }[];
};

export type NewAttempt = {
  id?: string;
  userId: string;
  kind: "placement" | "practice";
  cardId: string;
  card: AttemptCard;
} & ({ source: "typed"; typedAnswer: string } | { source: "spoken"; audio: Buffer; audioType: string });

export type AttemptStatus = "pending" | "graded" | "failed";

/** An attempt without its audio bytes (those are only read by the transcribe step). */
export type Attempt = {
  id: string;
  userId: string;
  kind: "placement" | "practice";
  cardId: string;
  card: AttemptCard;
  source: "typed" | "spoken";
  typedAnswer: string | null;
  audioType: string | null;
  audioBytes: number;
  transcript: string | null;
  status: AttemptStatus;
  correct: boolean | null;
  feedback: string | null;
  error: string | null;
  runId: string | null;
  createdAt: Date;
  gradedAt: Date | null;
};

const SELECT = `id::text, user_id, kind, card_id, card, source, typed_answer, audio_type,
  coalesce(octet_length(audio), 0) AS audio_bytes, transcript, status, correct, feedback, error,
  run_id, created_at, graded_at`;

export async function createAttempt(db: pg.Pool, a: NewAttempt): Promise<Attempt> {
  const { rows } = await db.query(
    `INSERT INTO attempts (id, user_id, kind, card_id, card, source, typed_answer, audio, audio_type)
     VALUES (coalesce($1::uuid, gen_random_uuid()), $2, $3, $4, $5, $6, $7, $8, $9) RETURNING ${SELECT}`,
    [
      a.id ?? null, a.userId, a.kind, a.cardId, JSON.stringify(a.card), a.source,
      a.source === "typed" ? a.typedAnswer : null,
      a.source === "spoken" ? a.audio : null,
      a.source === "spoken" ? a.audioType : null,
    ],
  );
  return toAttempt(rows[0]);
}

export async function getAttempt(db: pg.Pool, id: string): Promise<Attempt | undefined> {
  const { rows } = await db.query(`SELECT ${SELECT} FROM attempts WHERE id = $1`, [id]);
  return rows[0] && toAttempt(rows[0]);
}

/** The audio clip, for the transcribe step only. */
export async function getAttemptAudio(db: pg.Pool, id: string): Promise<{ audio: Buffer; audioType: string } | undefined> {
  const { rows } = await db.query("SELECT audio, audio_type FROM attempts WHERE id = $1 AND audio IS NOT NULL", [id]);
  return rows[0] && { audio: rows[0].audio, audioType: rows[0].audio_type };
}

/** A user's attempts, newest first. */
export async function listAttempts(db: pg.Pool, userId: string, opts: { kind?: string; limit?: number } = {}): Promise<Attempt[]> {
  const { rows } = await db.query(
    `SELECT ${SELECT} FROM attempts WHERE user_id = $1 AND ($2::text IS NULL OR kind = $2)
     ORDER BY created_at DESC, id DESC LIMIT $3`,
    [userId, opts.kind ?? null, opts.limit ?? 200],
  );
  return rows.map(toAttempt);
}

export async function countAttempts(db: pg.Pool, userId: string): Promise<Record<AttemptStatus, number>> {
  const { rows } = await db.query(
    "SELECT status, count(*)::int AS n FROM attempts WHERE user_id = $1 GROUP BY status",
    [userId],
  );
  const out: Record<AttemptStatus, number> = { pending: 0, graded: 0, failed: 0 };
  for (const r of rows) out[r.status as AttemptStatus] = r.n;
  return out;
}

export async function setAttemptRun(db: pg.Pool, id: string, runId: string): Promise<void> {
  await db.query("UPDATE attempts SET run_id = $2 WHERE id = $1", [id, runId]);
}

export async function setTranscript(db: pg.Pool, id: string, transcript: string): Promise<void> {
  await db.query("UPDATE attempts SET transcript = $2 WHERE id = $1", [id, transcript]);
}

/** Mark graded. Only a pending attempt moves, so a replayed flow can't regrade. Returns whether it moved. */
export async function markGraded(
  db: pg.Pool | pg.PoolClient,
  id: string,
  result: { correct: boolean; feedback: string },
): Promise<boolean> {
  const res = await db.query(
    "UPDATE attempts SET status = 'graded', correct = $2, feedback = $3, graded_at = now(), error = NULL WHERE id = $1 AND status = 'pending'",
    [id, result.correct, result.feedback],
  );
  return (res.rowCount ?? 0) > 0;
}

export async function markFailed(db: pg.Pool, id: string, error: string): Promise<void> {
  await db.query(
    "UPDATE attempts SET status = 'failed', error = $2, graded_at = now() WHERE id = $1 AND status = 'pending'",
    [id, error.slice(0, 500)],
  );
}

/** Part of "reset my ledger": the inbox goes too. */
export async function resetAttempts(db: pg.Pool | pg.PoolClient, userId: string): Promise<number> {
  const res = await db.query("DELETE FROM attempts WHERE user_id = $1", [userId]);
  return res.rowCount ?? 0;
}

function toAttempt(r: Record<string, any>): Attempt {
  return {
    id: r.id, userId: r.user_id, kind: r.kind, cardId: r.card_id, card: r.card, source: r.source,
    typedAnswer: r.typed_answer, audioType: r.audio_type, audioBytes: Number(r.audio_bytes),
    transcript: r.transcript, status: r.status, correct: r.correct, feedback: r.feedback,
    error: r.error, runId: r.run_id, createdAt: r.created_at, gradedAt: r.graded_at,
  };
}

/** Checked items right / total per placement sentence level, from the facts each placement attempt produced. */
export async function placementTallies(db: pg.Pool, userId: string): Promise<{ level: string; correct: number; total: number }[]> {
  const { rows } = await db.query(
    `SELECT a.card->>'level' AS level, count(*) FILTER (WHERE f.correct)::int AS correct, count(*)::int AS total
       FROM attempts a JOIN facts f ON f.attempt_id = a.id
      WHERE a.user_id = $1 AND a.kind = 'placement'
      GROUP BY 1`,
    [userId],
  );
  return rows;
}

/** Has this user any facts or answers at all? Decides whether / sends them to the placement. */
export async function hasHistory(db: pg.Pool, userId: string): Promise<boolean> {
  const { rows } = await db.query(
    "SELECT EXISTS (SELECT 1 FROM facts WHERE user_id = $1) OR EXISTS (SELECT 1 FROM attempts WHERE user_id = $1) AS any",
    [userId],
  );
  return rows[0].any;
}
