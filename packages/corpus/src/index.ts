// The corpus lives in code, not in Postgres. It's versioned JSON in this package,
// and the database only stores facts that point at its ids.
import { createRequire } from "node:module";
import type { VocabItem } from "./types.js";

export type { VocabItem, PartOfSpeech } from "./types.js";

type CorpusFile = { version: number; items: VocabItem[] };

// createRequire rather than an import attribute or import.meta.resolve, so it loads
// the same way under tsx, Node and Vitest.
const file: CorpusFile = createRequire(import.meta.url)("../data/vocab.v1.json");

export const corpusVersion = file.version;

/** Every vocab item, highest priority first. */
export const vocab: readonly VocabItem[] = Object.freeze(
  [...file.items].sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id)),
);

const byId = new Map(vocab.map((i) => [i.id, i]));

export function getVocabItem(id: string): VocabItem | undefined {
  return byId.get(id);
}

export function isVocabItemId(id: unknown): id is string {
  return typeof id === "string" && byId.has(id);
}
