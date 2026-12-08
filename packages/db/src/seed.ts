// Upserts the vocab corpus from @dimelo/corpus (packages/corpus/data/vocab.v1.json).
// Safe to run on every deploy. Items dropped from the corpus are deleted only if no
// fact references them, so the append-only ledger is never touched.
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import type { VocabItem } from "@dimelo/corpus/types";
import { createPool } from "./index.js";
import { explainConnectionError } from "./diagnose.js";

type Corpus = { version: number; items: VocabItem[] };

export async function loadCorpus(): Promise<Corpus> {
  // createRequire rather than import.meta.resolve: Vitest's module runner
  // doesn't support import.meta.resolve, and this runs in test global setup.
  const path = createRequire(import.meta.url).resolve("@dimelo/corpus/vocab.v1.json");
  return JSON.parse(await readFile(path, "utf8"));
}

export async function seed(connectionString = process.env.DATABASE_URL): Promise<{ upserted: number; pruned: number }> {
  const corpus = await loadCorpus();
  const rows = corpus.items.map((i) => ({
    id: i.id,
    spanish: i.lemma,
    english: i.en[0],
    english_options: i.en,
    pos: i.pos,
    priority: i.priority,
    prerequisite_ids: i.prerequisites,
    gender: i.gender ?? null,
    forms: i.forms,
    frequency_rank: i.rank,
    ambiguous_with: i.ambiguousWith,
    corpus_version: corpus.version,
  }));
  const pool = createPool(connectionString);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `INSERT INTO vocab_items (id, spanish, english, english_options, pos, priority, prerequisite_ids,
                                gender, forms, frequency_rank, ambiguous_with, corpus_version)
       SELECT * FROM jsonb_to_recordset($1::jsonb) AS x(
         id text, spanish text, english text, english_options text[], pos text, priority int, prerequisite_ids text[],
         gender text, forms text[], frequency_rank int, ambiguous_with text[], corpus_version int)
       ON CONFLICT (id) DO UPDATE SET spanish = EXCLUDED.spanish, english = EXCLUDED.english,
         english_options = EXCLUDED.english_options, pos = EXCLUDED.pos, priority = EXCLUDED.priority,
         prerequisite_ids = EXCLUDED.prerequisite_ids, gender = EXCLUDED.gender, forms = EXCLUDED.forms,
         frequency_rank = EXCLUDED.frequency_rank, ambiguous_with = EXCLUDED.ambiguous_with,
         corpus_version = EXCLUDED.corpus_version`,
      [JSON.stringify(rows)],
    );
    const pruned = await client.query(
      `DELETE FROM vocab_items v
        WHERE NOT (v.id = ANY($1::text[]))
          AND NOT EXISTS (SELECT 1 FROM vocab_facts f WHERE f.vocab_item_id = v.id)`,
      [rows.map((r) => r.id)],
    );
    await client.query("COMMIT");
    return { upserted: rows.length, pruned: pruned.rowCount ?? 0 };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
    await pool.end();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  seed()
    .then(({ upserted, pruned }) => console.log(`Seeded ${upserted} vocab items${pruned ? `, removed ${pruned} stale ones` : ""}.`))
    .catch((e) => { console.error(explainConnectionError(e) ?? e.message); process.exit(1); });
}
