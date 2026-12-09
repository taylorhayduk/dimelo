// Practice rounds and their written cards. See migrations/008_rounds_cards.sql.
import type pg from "pg";
import type { AttemptCard } from "./attempts.js";

export type Round = {
  id: string;
  userId: string;
  settings: Record<string, unknown>;
  /** CardSpec[] from @dimelo/fold, stored as given. */
  specs: { position: number; length: string; targets: string[]; [k: string]: unknown }[];
  createdAt: Date;
};

export type StoredCard = { id: string; roundId: string; position: number; card: AttemptCard };

export async function createRound(db: pg.Pool, r: { userId: string; settings: object; specs: object[] }): Promise<Round> {
  const { rows } = await db.query(
    "INSERT INTO rounds (user_id, settings, specs) VALUES ($1, $2, $3) RETURNING id::text, user_id, settings, specs, created_at",
    [r.userId, JSON.stringify(r.settings), JSON.stringify(r.specs)],
  );
  return toRound(rows[0]);
}

/** The round, if it belongs to userId (or any user when userId is omitted, for the workflow). */
export async function getRound(db: pg.Pool, id: string, userId?: string): Promise<Round | undefined> {
  const { rows } = await db.query(
    "SELECT id::text, user_id, settings, specs, created_at FROM rounds WHERE id = $1 AND ($2::text IS NULL OR user_id = $2)",
    [id, userId ?? null],
  );
  return rows[0] && toRound(rows[0]);
}

/** Store written cards. A position that already has a card keeps it: replays write nothing. Returns what was new. */
export async function insertCards(db: pg.Pool, round: Pick<Round, "id" | "userId">, cards: { position: number; card: AttemptCard }[]): Promise<StoredCard[]> {
  if (!cards.length) return [];
  const { rows } = await db.query(
    `INSERT INTO cards (round_id, user_id, position, card)
     SELECT $1, $2, p, c FROM unnest($3::int[], $4::jsonb[]) AS t(p, c)
     ON CONFLICT (round_id, position) DO NOTHING
     RETURNING id::text, round_id::text, position, card`,
    [round.id, round.userId, cards.map((c) => c.position), cards.map((c) => JSON.stringify(c.card))],
  );
  return rows.map(toCard);
}

export async function listCards(db: pg.Pool, roundId: string): Promise<StoredCard[]> {
  const { rows } = await db.query("SELECT id::text, round_id::text, position, card FROM cards WHERE round_id = $1 ORDER BY position", [roundId]);
  return rows.map(toCard);
}

/** One written card, only for its owner: what an answer to it is graded against. */
export async function getCard(db: pg.Pool, id: string, userId: string): Promise<StoredCard | undefined> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return undefined;
  const { rows } = await db.query("SELECT id::text, round_id::text, position, card FROM cards WHERE id = $1 AND user_id = $2", [id, userId]);
  return rows[0] && toCard(rows[0]);
}

/** Part of "reset my ledger": the user's rounds and cards. */
export async function resetRounds(db: pg.Pool | pg.PoolClient, userId: string): Promise<number> {
  const client = "release" in db ? db : await db.connect();
  const own = client !== db;
  try {
    if (own) await client.query("BEGIN");
    await client.query("SET LOCAL dimelo.allow_ledger_delete = 'on'");
    await client.query("DELETE FROM cards WHERE user_id = $1", [userId]);
    const res = await client.query("DELETE FROM rounds WHERE user_id = $1", [userId]);
    if (own) await client.query("COMMIT");
    return res.rowCount ?? 0;
  } catch (err) {
    if (own) await client.query("ROLLBACK");
    throw err;
  } finally {
    if (own) (client as pg.PoolClient).release();
  }
}

const toRound = (r: { id: string; user_id: string; settings: Round["settings"]; specs: Round["specs"]; created_at: Date }): Round =>
  ({ id: r.id, userId: r.user_id, settings: r.settings, specs: r.specs, createdAt: r.created_at });
const toCard = (r: { id: string; round_id: string; position: number; card: AttemptCard }): StoredCard =>
  ({ id: r.id, roundId: r.round_id, position: r.position, card: r.card });
