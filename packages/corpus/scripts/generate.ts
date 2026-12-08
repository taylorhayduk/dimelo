/**
 * Builds data/<corpus>/vocab.v<N>.json for every language (or one, with --lang) from pinned
 * open data. No LLM, no API keys, no cost.
 *
 *   npm run corpus:generate                 # every corpus under data/ with a build section
 *   npm run corpus:generate -- --lang es    # one language
 *   npm run corpus:check                    # fail if any committed vocab.json is stale (CI)
 *
 * Sources listed in each corpus.json are downloaded once into .cache/ (gitignored) and
 * verified by SHA-256, so a regenerate is offline after the first run and byte-identical.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseFrequencyCsv, parseWiktionaryData } from "../src/adapters/doozan.js";
import { foldToLemmas, folder, parseFrequencyWords, parseKaikki } from "../src/adapters/kaikki.js";
import { buildVocab, serialize, targetSize } from "../src/build.js";
import { LEVELS, type Curation, type DictEntry, type LemmaRow, type CorpusManifest, type Source, type VocabBuild } from "../src/types.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DATA = join(ROOT, "data");
const CACHE = join(ROOT, ".cache");

async function load(src: Source): Promise<string> {
  const path = join(CACHE, `${src.sha256.slice(0, 12)}-${src.url.split("/").pop()}`);
  if (!existsSync(path)) {
    mkdirSync(CACHE, { recursive: true });
    console.log(`Downloading ${src.url}`);
    const res = await fetch(src.url);
    if (!res.ok) throw new Error(`GET ${src.url} failed: ${res.status}`);
    writeFileSync(path, Buffer.from(await res.arrayBuffer()));
  }
  const bytes = readFileSync(path);
  const actual = createHash("sha256").update(bytes).digest("hex");
  if (actual !== src.sha256) {
    throw new Error(`${src.url}: SHA-256 ${actual} does not match pinned ${src.sha256}. Delete .cache/ and retry.`);
  }
  return bytes.toString("utf8");
}

/** Run the language's adapter: sources in, LemmaRow[] and dictionary out. */
async function adapt(v: VocabBuild): Promise<{ rows: LemmaRow[]; dict: Map<string, DictEntry> }> {
  const s = v.sources;
  if (v.adapter === "doozan") {
    const rows = parseFrequencyCsv(await load(s.frequency));
    // Only parse dictionary entries for lemmas we could pick, which keeps memory small.
    const wanted = new Set(rows.slice(0, targetSize(v.levels) * 2).map((r) => r.lemma));
    return { rows, dict: parseWiktionaryData(await load(s.dictionary), wanted) };
  }
  const fold = folder(v.foldDiacritics);
  const data = parseKaikki(await load(s.dictionary), fold);
  return { rows: foldToLemmas(parseFrequencyWords(await load(s.frequency)), data, fold), dict: data.dict };
}

async function generate(id: string, check: boolean): Promise<boolean> {
  const dir = join(DATA, id);
  const manifest: CorpusManifest = JSON.parse(readFileSync(join(dir, "corpus.json"), "utf8"));
  const build = manifest.build?.vocab;
  if (!build) throw new Error(`${id}: corpus.json has no build.vocab section`);
  const curation: Curation = JSON.parse(readFileSync(join(dir, "curation.json"), "utf8"));
  const { rows, dict } = await adapt(build);
  for (const key of Object.keys(curation.include)) if (!dict.has(key)) throw new Error(`${id}: include "${key}" is not in the dictionary`);

  const { items, skipped } = buildVocab(rows, dict, curation, manifest, build);
  const json = serialize(items, {
    corpus: manifest.id,
    version: manifest.version,
    generatedBy: "packages/corpus/scripts/generate.ts",
    sources: Object.fromEntries(Object.entries(build.sources).map(([k, v]) => [k, { url: v.url, license: v.license }])),
    license: "CC BY-SA 4.0, see packages/corpus/NOTICE.md",
  });

  const reasons = new Map<string, number>();
  for (const s of skipped) reasons.set(s.reason.replace(/^curation: .*/, "curation"), (reasons.get(s.reason.replace(/^curation: .*/, "curation")) ?? 0) + 1);
  const perLevel = LEVELS.map((l) => `${l} ${items.filter((i) => i.level === l).length}`).join(", ");
  console.log(`${id}: ${items.length} items (${perLevel}); skipped ${skipped.length}: ${[...reasons].map(([r, n]) => `${n} ${r}`).join(", ")}`);

  const out = join(dir, manifest.files.vocab);
  if (check) {
    const ok = existsSync(out) && readFileSync(out, "utf8") === json;
    console.log(ok ? `${id}: ${manifest.files.vocab} is up to date` : `${id}: ${manifest.files.vocab} is out of date. Run: npm run corpus:generate -- --lang ${id}`);
    return ok;
  }
  writeFileSync(out, json);
  console.log(`${id}: wrote ${out}`);
  return true;
}

async function main() {
  const args = process.argv.slice(2);
  const check = args.includes("--check");
  const lang = args.includes("--lang") ? args[args.indexOf("--lang") + 1] : undefined;
  const ids = lang ? [lang] : readdirSync(DATA).filter((d) => existsSync(join(DATA, d, "corpus.json")) && JSON.parse(readFileSync(join(DATA, d, "corpus.json"), "utf8")).build?.vocab).sort();
  let ok = true;
  for (const id of ids) ok = (await generate(id, check)) && ok;
  if (!ok) process.exit(1);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
