// Attempts (append-only answers) and attempt_events (what happened to each).
// See migrations/003_attempts.sql and 004_append_only_attempts.sql.
import type pg from "pg";

/** What the grader checks an answer against. A snapshot taken when the answer arrives. */
export type AttemptCard = {
  prompt: string;
  /** One correct answer, for feedback. */
  reference?: string;
  level?: string;
  /** Why this card was shown: "placement", or the scheduler's kind (review, learn, probe, grammar). */
  why?: string;
  /** en-es (default): English shown, Spanish answered. es-en: Spanish shown, English answered (skill recognize). */
  direction?: "en-es" | "es-en";
  /** word | phrase | sentence, for written cards. */
  length?: string;
  hint?: string;
  /** Which card writer made it: "word@1", "fake@1", "gemini:<model>", "fallback@1". */
  writer?: string;
  /** expect: normalized text a right answer contains; alternatives: other texts that also count. */
  items: { itemId: string; skill: string; expect: string; alternatives?: string[] }[];
};

export type AttemptOutcome = "answered" | "dont_know" | "skipped" | "timeout";

/** How the answer was given. All optional: a placement answer just has the defaults. */
export type AttemptContext = {
  /** Default "answered". "dont_know" and "skipped" may come without text or audio. */
  outcome?: AttemptOutcome;
  /** Card shown -> answer started, in ms. */
  latencyMs?: number | null;
  hintUsed?: boolean;
  shownAt?: Date | null;
  corpusVersion?: number | null;
};

export type NewAttempt = {
  id?: string;
  userId: string;
  kind: "placement" | "practice";
  cardId: string;
  card: AttemptCard;
} & AttemptContext & (
  | { source: "typed"; typedAnswer: string }
  | { source: "spoken"; audio: Buffer; audioType: string }
  | { source: "typed" | "spoken"; outcome: "dont_know" | "skipped" | "timeout" }
);

export type AttemptStatus = "pending" | "graded" | "failed";

/**
 * An attempt as the app sees it: the immutable row (without its audio bytes, which
 * only the transcribe step reads) plus what its events say so far. status,
 * transcript, correct, feedback, error and runId are derived from attempt_events.
 */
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
  outcome: AttemptOutcome;
  latencyMs: number | null;
  hintUsed: boolean;
  shownAt: Date | null;
  corpusVersion: number | null;
  transcript: string | null;
  status: AttemptStatus;
  correct: boolean | null;
  feedback: string | null;
  grader: string | null;
  error: string | null;
  /** How many grading runs failed. A new run after a failure gets a fresh idempotency key from this. */
  failures: number;
  runId: string | null;
  createdAt: Date;
  gradedAt: Date | null;
};

export type AttemptEventKind = "run_started" | "transcribed" | "graded" | "failed" | "correction_seen";

// The attempt row plus its latest event of each kind. Status comes from the
// deciding event: 'graded' if there is one (at most one: a unique index), else the
// latest of 'failed' and 'run_started' (a failure followed by a new run is pending
// again: failed answers can be graded again from their saved audio).
const STATUS = `CASE t.kind WHEN 'graded' THEN 'graded' WHEN 'failed' THEN 'failed' ELSE 'pending' END`;
const SELECT = `a.id::text, a.user_id, a.kind, a.card_id, a.card, a.source, a.typed_answer, a.audio_type,
  coalesce(octet_length(a.audio), 0) AS audio_bytes, a.outcome, a.latency_ms, a.hint_used, a.shown_at,
  a.corpus_version, a.created_at,
  (SELECT e.run_id FROM attempt_events e WHERE e.attempt_id = a.id AND e.kind = 'run_started' ORDER BY e.id DESC LIMIT 1) AS run_id,
  (SELECT e.transcript FROM attempt_events e WHERE e.attempt_id = a.id AND e.kind = 'transcribed' ORDER BY e.id DESC LIMIT 1) AS transcript,
  (SELECT count(*)::int FROM attempt_events e WHERE e.attempt_id = a.id AND e.kind = 'failed') AS failures,
  ${STATUS} AS status, t.correct, t.feedback, t.grader, t.error,
  CASE WHEN t.kind IN ('graded','failed') THEN t.created_at END AS graded_at`;
const FROM = `attempts a LEFT JOIN LATERAL (
    SELECT e.* FROM attempt_events e
     WHERE e.attempt_id = a.id AND e.kind IN ('graded','failed','run_started')
     ORDER BY (e.kind = 'graded') DESC, e.id DESC LIMIT 1
  ) t ON true`;

export async function createAttempt(db: pg.Pool, a: NewAttempt): Promise<Attempt> {
  const typed = "typedAnswer" in a ? a.typedAnswer : null;
  const audio = "audio" in a ? a.audio : null;
  const audioType = "audioType" in a ? a.audioType : null;
  const { rows } = await db.query(
    `INSERT INTO attempts (id, user_id, kind, card_id, card, source, typed_answer, audio, audio_type,
                           outcome, latency_ms, hint_used, shown_at, corpus_version)
     VALUES (coalesce($1::uuid, gen_random_uuid()), $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
     RETURNING id::text`,
    [
      a.id ?? null, a.userId, a.kind, a.cardId, JSON.stringify(a.card), a.source, typed, audio, audioType,
      a.outcome ?? "answered", a.latencyMs ?? null, a.hintUsed ?? false, a.shownAt ?? null, a.corpusVersion ?? null,
    ],
  );
  return (await getAttempt(db, rows[0].id))!;
}

export async function getAttempt(db: pg.Pool | pg.PoolClient, id: string): Promise<Attempt | undefined> {
  const { rows } = await db.query(`SELECT ${SELECT} FROM ${FROM} WHERE a.id = $1`, [id]);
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
    `SELECT ${SELECT} FROM ${FROM} WHERE a.user_id = $1 AND ($2::text IS NULL OR a.kind = $2)
     ORDER BY a.created_at DESC, a.id DESC LIMIT $3`,
    [userId, opts.kind ?? null, opts.limit ?? 200],
  );
  return rows.map(toAttempt);
}

export async function countAttempts(db: pg.Pool, userId: string): Promise<Record<AttemptStatus, number>> {
  const { rows } = await db.query(
    `SELECT ${STATUS} AS status, count(*)::int AS n FROM ${FROM}
      WHERE a.user_id = $1 GROUP BY 1`,
    [userId],
  );
  const out: Record<AttemptStatus, number> = { pending: 0, graded: 0, failed: 0 };
  for (const r of rows) out[r.status as AttemptStatus] = r.n;
  return out;
}

/** Append one event. Returns false, writing nothing, once the attempt is graded: nothing follows a grade. */
async function appendEvent(
  db: pg.Pool | pg.PoolClient,
  attemptId: string,
  kind: AttemptEventKind,
  fields: { runId?: string; transcript?: string; correct?: boolean; feedback?: string; grader?: string; error?: string } = {},
): Promise<boolean> {
  const res = await db.query(
    `INSERT INTO attempt_events (attempt_id, kind, run_id, transcript, correct, feedback, grader, error)
     SELECT $1, $2, $3, $4, $5, $6, $7, $8
      WHERE NOT EXISTS (SELECT 1 FROM attempt_events WHERE attempt_id = $1 AND kind = 'graded')
     ON CONFLICT (attempt_id) WHERE kind = 'graded' DO NOTHING`,
    [
      attemptId, kind, fields.runId ?? null, fields.transcript ?? null, fields.correct ?? null,
      fields.feedback ?? null, fields.grader ?? null, fields.error ?? null,
    ],
  );
  return (res.rowCount ?? 0) > 0;
}

/** The gradeAnswer run started for this attempt (for the dashboard link). */
export async function setAttemptRun(db: pg.Pool, id: string, runId: string): Promise<void> {
  await appendEvent(db, id, "run_started", { runId });
}

/** The transcribe step's result. A replay appends another; the latest wins. */
export async function setTranscript(db: pg.Pool, id: string, transcript: string): Promise<void> {
  await appendEvent(db, id, "transcribed", { transcript });
}

/**
 * Record the grade. Only the first terminal event sticks (unique index), so a
 * replayed flow can't regrade. Returns whether this call recorded it; call it in
 * the same transaction as appendFacts and roll back on false.
 */
export async function markGraded(
  db: pg.Pool | pg.PoolClient,
  id: string,
  result: { correct: boolean; feedback: string; grader?: string },
): Promise<boolean> {
  return appendEvent(db, id, "graded", result);
}

/** This run couldn't grade it. The answer stays and can be graded again (see listRegradable). Does nothing once graded. */
export async function markFailed(db: pg.Pool, id: string, error: string): Promise<void> {
  await appendEvent(db, id, "failed", { error: error.slice(0, 500) });
}

/**
 * "Got it" on the correction for one of the user's attempts. The only event that may
 * follow a grade; once per attempt. Returns false for someone else's attempt, an
 * unknown id, or a repeat.
 */
export async function markCorrectionSeen(db: pg.Pool, userId: string, attemptId: string): Promise<boolean> {
  const res = await db.query(
    `INSERT INTO attempt_events (attempt_id, kind)
     SELECT id, 'correction_seen' FROM attempts WHERE id = $1 AND user_id = $2
     ON CONFLICT (attempt_id) WHERE kind = 'correction_seen' DO NOTHING`,
    [attemptId, userId],
  );
  return res.rowCount === 1;
}

/**
 * Answers whose last grading run failed: what "grade again" re-runs. With no
 * userId, every user's (the regrade script). Oldest first.
 */
export async function listRegradable(db: pg.Pool, userId?: string): Promise<Attempt[]> {
  const { rows } = await db.query(
    `SELECT ${SELECT} FROM ${FROM} WHERE ${STATUS} = 'failed' AND ($1::text IS NULL OR a.user_id = $1)
     ORDER BY a.created_at, a.id`,
    [userId ?? null],
  );
  return rows.map(toAttempt);
}

/** Part of "reset my ledger": the attempts and their events go too (the one sanctioned delete). */
export async function resetAttempts(db: pg.Pool | pg.PoolClient, userId: string): Promise<number> {
  const client = "release" in db ? db : await db.connect();
  const own = client !== db;
  try {
    if (own) await client.query("BEGIN");
    await client.query("SET LOCAL dimelo.allow_ledger_delete = 'on'");
    const res = await client.query("DELETE FROM attempts WHERE user_id = $1", [userId]);
    if (own) await client.query("COMMIT");
    return res.rowCount ?? 0;
  } catch (err) {
    if (own) await client.query("ROLLBACK");
    throw err;
  } finally {
    if (own) (client as pg.PoolClient).release();
  }
}

function toAttempt(r: Record<string, any>): Attempt {
  return {
    id: r.id, userId: r.user_id, kind: r.kind, cardId: r.card_id, card: r.card, source: r.source,
    typedAnswer: r.typed_answer, audioType: r.audio_type, audioBytes: Number(r.audio_bytes),
    outcome: r.outcome, latencyMs: r.latency_ms, hintUsed: r.hint_used, shownAt: r.shown_at,
    corpusVersion: r.corpus_version,
    transcript: r.transcript, status: r.status, correct: r.correct, feedback: r.feedback, grader: r.grader,
    error: r.error, failures: r.failures, runId: r.run_id, createdAt: r.created_at, gradedAt: r.graded_at,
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
