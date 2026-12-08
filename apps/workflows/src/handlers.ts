// Task bodies as plain functions: no SDK, no Render. tasks.ts registers them,
// and tests call them directly with a pool pointed at a throwaway database.
import type pg from "pg";
import { appendFacts, listFacts, type FactInput } from "@dimelo/db";
import { cardPrompt, corpora, DEFAULT_CORPUS, validateFact } from "@dimelo/corpus";
import { schedule } from "@dimelo/fold";

export async function dbPing(db: pg.Pool) {
  const host = new URL(process.env.DATABASE_URL ?? "postgres://unset").hostname;
  const { rows } = await db.query("SELECT now() AS now, count(*)::int AS facts FROM facts");
  return {
    dbHost: host,
    now: rows[0].now as Date,
    facts: rows[0].facts as number,
    corpora: Object.fromEntries(
      Object.values(corpora).map((c) => [c.manifest.id, { version: c.manifest.version, vocabItems: c.vocab.length }]),
    ),
  };
}

export type RecordResult =
  | { recorded: true; factIds: string[] }
  | { recorded: false; reason: string };

/**
 * Validate every fact against its corpus manifest, then append them all in one
 * statement. Facts usually come from one attempt: a single answer can show several
 * items and skills (and if the user said a different word entirely, the grader
 * writes recall ✗ for the expected item, tagged <corpus>:lexical:...).
 *
 * Invalid input is returned as a rejection, not thrown: a throw would be retried,
 * and retrying can't fix a bad id.
 */
export async function recordFacts(db: pg.Pool, facts: FactInput[]): Promise<RecordResult> {
  if (!Array.isArray(facts) || facts.length === 0) return { recorded: false, reason: "No facts to record." };
  for (const [i, f] of facts.entries()) {
    const problem = validateFact(f);
    if (problem) return { recorded: false, reason: facts.length > 1 ? `Fact ${i}: ${problem}` : problem };
  }
  const saved = await appendFacts(db, facts);
  return { recorded: true, factIds: saved.map((f) => f.id) };
}

export interface GenerateCardsArgs {
  userId: string;
  /** ISO time to plan for. Default: now. Passing it makes a run replayable. */
  at?: string;
  size?: number;
}

/**
 * Build a deck from the user's facts: a pure schedule over the fold, plus each
 * card's prompt. Nothing is stored: the same facts and time give the same deck, so
 * the web service can compute it too, and any deck can be replayed later.
 */
export async function generateCards(db: pg.Pool, { userId, at, size }: GenerateCardsArgs) {
  const now = at ? new Date(at) : new Date();
  const facts = await listFacts(db, userId);
  const plan = schedule(corpora[DEFAULT_CORPUS], facts, now, { size });
  return {
    at: now.toISOString(),
    facts: facts.length,
    cards: plan.cards.map((c) => ({ ...c, ...cardPrompt(c.itemId)! })),
    mix: plan.mix,
    recurringTags: plan.recurringTags,
    bands: plan.bands,
  };
}
