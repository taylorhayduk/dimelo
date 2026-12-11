// Lessons from the buildLesson agent. See migrations/009_lessons.sql.
import type pg from "pg";

export type LessonStep = { turn: number; tool: string; args: unknown; summary: string };

export type Lesson = {
  id: string;
  userId: string;
  createdAt: Date;
  status: "writing" | "done" | "failed";
  markdown: string | null;
  error: string | null;
  trace: LessonStep[];
  model: string | null;
  finishedAt: Date | null;
  /** The workflow run writing it, once the flow has started. */
  runId: string | null;
};

const SELECT = `SELECT l.id::text, l.user_id, l.created_at, r.markdown, r.error, r.trace, r.model, r.created_at AS finished_at, lr.run_id
  FROM lessons l LEFT JOIN lesson_results r ON r.lesson_id = l.id LEFT JOIN lesson_runs lr ON lr.lesson_id = l.id`;

export async function createLesson(db: pg.Pool, userId: string): Promise<Lesson> {
  const { rows } = await db.query("INSERT INTO lessons (user_id) VALUES ($1) RETURNING id::text", [userId]);
  return (await getLesson(db, rows[0].id))!;
}

/** The lesson, if it belongs to userId (or any user when userId is omitted, for the workflow). */
export async function getLesson(db: pg.Pool, id: string, userId?: string): Promise<Lesson | undefined> {
  const { rows } = await db.query(`${SELECT} WHERE l.id = $1 AND ($2::text IS NULL OR l.user_id = $2)`, [id, userId ?? null]);
  return rows[0] && toLesson(rows[0]);
}

export async function latestLesson(db: pg.Pool, userId: string): Promise<Lesson | undefined> {
  const { rows } = await db.query(`${SELECT} WHERE l.user_id = $1 ORDER BY l.created_at DESC LIMIT 1`, [userId]);
  return rows[0] && toLesson(rows[0]);
}

/** Store what the agent made. A lesson that already has a result keeps it: replays write nothing. */
export async function saveLessonResult(
  db: pg.Pool,
  r: { lessonId: string; model: string; trace: LessonStep[] } & ({ markdown: string; error?: undefined } | { error: string; markdown?: undefined }),
): Promise<boolean> {
  const res = await db.query(
    `INSERT INTO lesson_results (lesson_id, markdown, error, trace, model) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (lesson_id) DO NOTHING`,
    [r.lessonId, r.markdown ?? null, r.error ?? null, JSON.stringify(r.trace), r.model],
  );
  return (res.rowCount ?? 0) > 0;
}

/** Remember which workflow run is writing the lesson. Set once. */
export async function setLessonRun(db: pg.Pool, lessonId: string, runId: string): Promise<void> {
  await db.query("INSERT INTO lesson_runs (lesson_id, run_id) VALUES ($1, $2) ON CONFLICT (lesson_id) DO NOTHING", [lessonId, runId]);
}

function toLesson(r: Record<string, unknown>): Lesson {
  const finished = r.finished_at as Date | null;
  return {
    id: r.id as string,
    userId: r.user_id as string,
    createdAt: r.created_at as Date,
    status: !finished ? "writing" : r.markdown != null ? "done" : "failed",
    markdown: (r.markdown as string | null) ?? null,
    error: (r.error as string | null) ?? null,
    trace: (r.trace as LessonStep[] | null) ?? [],
    model: (r.model as string | null) ?? null,
    finishedAt: finished,
    runId: (r.run_id as string | null) ?? null,
  };
}
