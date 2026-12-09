// The fake AI provider: deterministic transcripts and grades, no API keys, no network.
// It's the default, so a fresh fork deploys and the whole loop runs for free.
import { createHash } from "node:crypto";
import { getItem, LEVELS, normalizeAnswer, type Level } from "@dimelo/corpus";
import type { AttemptCard } from "@dimelo/db";
import type { Grade, Grader, Providers, Transcriber } from "./types.js";
import { fakeCardWriter } from "./cards.js";

/** A number in [0, 1) from a string, the same every time: replays see the same answer. */
function unit(...parts: string[]): number {
  return createHash("sha256").update(parts.join("|")).digest().readUInt32BE(0) / 2 ** 32;
}

function levelIndex(level: string | undefined): number {
  const i = LEVELS.indexOf(level as Level);
  return i === -1 ? 0 : i;
}

export type FakeOptions = {
  /** The level the simulated learner speaks at. Above it they miss more. Env FAKE_LEARNER_LEVEL, default B1. */
  learnerLevel?: string;
  /** "min-max" ms of pretend transcription time, so results land out of order. Env FAKE_LATENCY_MS, default 800-4000. */
  latencyMs?: string;
};

/**
 * Simulates what a learner at `learnerLevel` would say: the reference answer, with
 * some checked words dropped. Items at or below their level slip 5% of the time;
 * each level above adds 35 points (B1 learner: B2 items missed 40%, C1 75%).
 * Real speech isn't looked at, so any clip works, even silence.
 */
export function fakeTranscriber(opts: FakeOptions = {}): Transcriber {
  const learner = levelIndex(opts.learnerLevel ?? process.env.FAKE_LEARNER_LEVEL ?? "B1");
  const [lo, hi] = (opts.latencyMs ?? process.env.FAKE_LATENCY_MS ?? "800-4000").split("-").map(Number);
  return {
    name: "fake@1",
    async transcribe({ attemptId, card }) {
      const wait = (lo || 0) + unit(attemptId, "latency") * Math.max((hi ?? lo ?? 0) - (lo || 0), 0);
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      let said = normalizeAnswer(card.reference ?? "");
      for (const check of card.items) {
        const level = levelIndex(getItem(check.itemId)?.level ?? card.level);
        const missChance = Math.min(0.05 + Math.max(level - learner, 0) * 0.35, 0.95);
        if (unit(attemptId, check.itemId, check.skill) < missChance) said = said.replace(check.expect, "eh");
      }
      return said.replace(/\s+/g, " ").trim();
    },
  };
}

/**
 * Grades by looking for each check's `expect` text in the normalized answer. Good
 * enough for typed answers and the fake transcripts; a model grader replaces it.
 * A missing vocab word is tagged lexical (a missing fact is never a correct fact).
 */
export function fakeGrader(): Grader {
  return {
    name: "fake@1",
    async grade({ transcript, card }) {
      const said = normalizeAnswer(transcript);
      // Each check gets its own slot, and expected/produced from the card's expect
      // text: the fake can't tell which words belong together, a model grader can.
      const checks = card.items.map((c, slot) => {
        const correct = [c.expect, ...(c.alternatives ?? [])].some((e) => e && said.includes(e));
        const item = getItem(c.itemId);
        const errorTags = correct ? [] : item?.type === "gram" ? item.errorTags.slice(0, 1) : [`${c.itemId.split(":")[0]}:lexical:not-said`];
        return { itemId: c.itemId, skill: c.skill, correct, errorTags, slot, expected: c.expect, produced: correct ? c.expect : null };
      });
      return { correct: checks.every((c) => c.correct), feedback: feedback(card, checks), checks };
    },
  };
}

function feedback(card: AttemptCard, checks: Grade["checks"]): string {
  if (checks.every((c) => c.correct)) return "Spot on.";
  const ref = card.reference ? ` One way to say it: “${card.reference}”` : "";
  const missed = checks.filter((c) => !c.correct).length;
  return missed === 1 ? `Nearly: one part was missing.${ref}` : `${missed} parts were missing.${ref}`;
}

export function fakeProviders(opts: FakeOptions = {}): Providers {
  return { transcriber: fakeTranscriber(opts), grader: fakeGrader(), writer: fakeCardWriter() };
}
