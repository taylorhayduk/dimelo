/**
 * Builds data/es/vocab.v1.json from pinned open data. No LLM, no API keys, no cost.
 *
 *   npm run generate -w packages/corpus          # write data/es/vocab.v1.json
 *   npm run generate -w packages/corpus -- --check   # fail if the committed file is stale (CI)
 *
 * Sources are downloaded once into .cache/ (gitignored) and verified by SHA-256,
 * so a regenerate is offline after the first run and always byte-identical.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildCorpus, DEFAULT_CONFIG, serialize } from "../src/build.js";
import { parseFrequencyCsv, parseWiktionaryData } from "../src/parse.js";
import type { Curation } from "../src/types.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CACHE = join(ROOT, ".cache");
const OUT = join(ROOT, "data", "es", "vocab.v1.json");

// doozan/spanish_data, pinned. frequency.csv is lemmatized OpenSubtitles counts
// (from hermitdave/FrequencyWords); es-en.data is parsed English Wiktionary.
const COMMIT = "d23e4048b98f58fa75da92aa44295af418c31cd6";
const BASE = `https://raw.githubusercontent.com/doozan/spanish_data/${COMMIT}`;
const SOURCES = {
  frequency: { file: "frequency.csv", sha256: "074fce79bac9243fd0458a31ccc9c6fcb639e7261d69c46ebe8bea84886281a4" },
  dictionary: { file: "es-en.data", sha256: "3ed3e38fc545ee0d0d2492e1c2e6fa971c60f1964defd33fcc24bb5bbecb94af" },
} as const;

async function load(src: { file: string; sha256: string }): Promise<string> {
  const path = join(CACHE, `${COMMIT.slice(0, 7)}-${src.file}`);
  if (!existsSync(path)) {
    mkdirSync(CACHE, { recursive: true });
    const url = `${BASE}/${src.file}`;
    console.log(`Downloading ${url}`);
    const res = await fetch(url);
    if (!res.ok) throw new Error(`GET ${url} failed: ${res.status}`);
    writeFileSync(path, Buffer.from(await res.arrayBuffer()));
  }
  const bytes = readFileSync(path);
  const actual = createHash("sha256").update(bytes).digest("hex");
  if (actual !== src.sha256) {
    throw new Error(`${src.file}: SHA-256 ${actual} does not match pinned ${src.sha256}. Delete .cache/ and retry.`);
  }
  return bytes.toString("utf8");
}

async function main() {
  const check = process.argv.includes("--check");
  const curation: Curation = JSON.parse(readFileSync(join(ROOT, "data", "es", "curation.json"), "utf8"));

  const rows = parseFrequencyCsv(await load(SOURCES.frequency));
  // Only parse dictionary entries for lemmas we could pick, which keeps memory small.
  const wanted = new Set(rows.slice(0, 2000).map((r) => r.lemma));
  for (const key of Object.keys(curation.include)) wanted.add(key.split("/")[0]);
  const dict = parseWiktionaryData(await load(SOURCES.dictionary), wanted);

  const { items, skipped } = buildCorpus(rows, dict, curation, DEFAULT_CONFIG);
  const json = serialize(items, {
    version: 1,
    generatedBy: "packages/corpus/scripts/generate.ts",
    sources: {
      commit: `doozan/spanish_data@${COMMIT}`,
      frequency: "OpenSubtitles 2018 via hermitdave/FrequencyWords (CC BY-SA 4.0)",
      glosses: "English Wiktionary via doozan/spanish_data (CC BY-SA 4.0)",
    },
    license: "CC BY-SA 4.0, see packages/corpus/NOTICE.md",
  });

  for (const s of skipped) console.log(`skip ${s.key.padEnd(18)} ${s.reason}`);
  const ambiguous = items.filter((i) => i.ambiguousWith.length > 0).length;
  console.log(`${items.length} items, ${skipped.length} skipped, ${ambiguous} share an English prompt`);

  if (check) {
    const current = existsSync(OUT) ? readFileSync(OUT, "utf8") : "";
    if (current !== json) {
      console.error("data/es/vocab.v1.json is out of date. Run: npm run generate -w packages/corpus");
      process.exit(1);
    }
    console.log("data/es/vocab.v1.json is up to date");
    return;
  }
  writeFileSync(OUT, json);
  console.log(`Wrote ${OUT}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
