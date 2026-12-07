// Upserts the vocab corpus from seed/vocab.json. Safe to run on every deploy.
import { readFile } from "node:fs/promises";
import { createPool } from "./index.js";

type Seed = { version: number; items: { id: string; spanish: string; english: string; pos: string; priority: number; prerequisiteIds: string[] }[] };

export async function seed(connectionString = process.env.DATABASE_URL): Promise<number> {
  const data: Seed = JSON.parse(await readFile(new URL("../seed/vocab.json", import.meta.url), "utf8"));
  const pool = createPool(connectionString);
  try {
    await pool.query(
      `INSERT INTO vocab_items (id, spanish, english, pos, priority, prerequisite_ids, corpus_version)
       SELECT * FROM jsonb_to_recordset($1::jsonb)
         AS x(id text, spanish text, english text, pos text, priority int, "prerequisiteIds" text[], version int)
       ON CONFLICT (id) DO UPDATE SET spanish = EXCLUDED.spanish, english = EXCLUDED.english, pos = EXCLUDED.pos,
         priority = EXCLUDED.priority, prerequisite_ids = EXCLUDED.prerequisite_ids, corpus_version = EXCLUDED.corpus_version`,
      [JSON.stringify(data.items.map((i) => ({ ...i, version: data.version })))],
    );
    return data.items.length;
  } finally {
    await pool.end();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  seed().then((n) => console.log(`Seeded ${n} vocab items.`)).catch((e) => { console.error(e.message); process.exit(1); });
}
