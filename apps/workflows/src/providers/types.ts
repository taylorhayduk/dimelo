import type { CardWriter } from "./cards.js";
import type { AttemptCard } from "@dimelo/db";

/** Turns a short audio clip into text. */
export interface Transcriber {
  /** Recorded on every fact as part of `grader`, e.g. "fake@1". */
  name: string;
  transcribe(input: {
    attemptId: string;
    audio: Buffer;
    audioType: string;
    /**
     * What the learner was asked, so a fake can simulate an answer. Real
     * transcribers must NOT pass the reference answer or expected forms to the
     * model: a listener that knows the answer tends to hear it (see docs/providers.md).
     */
    card: AttemptCard;
  }): Promise<string>;
}

/** One checked item in an answer. */
export interface Check {
  itemId: string;
  skill: string;
  correct: boolean;
  errorTags: string[];
  // Detail for the AI-ready ledger (docs/ledger-ai-ready.md). Model graders fill
  // these; recordGrade stores them once the facts table has the columns.
  /** Facts about the same word or span in one answer share a slot (0, 1, 2...). */
  slot?: number;
  /** The form that was right here, e.g. "comía". */
  expected?: string;
  /** The form the learner said, e.g. "comí". null = they left it out. */
  produced?: string | null;
  /** The corpus item they used instead, e.g. "es:vocab:conocer:verb". */
  confusedWith?: string;
  /** Universal Dependencies features of the expected form, e.g. {"Tense":"Imp","Person":"1"}. */
  features?: Record<string, string>;
  /** How sure the grader is about this check, 0 to 1. Low when the audio was unclear. */
  confidence?: number;
}

export interface Grade {
  /** Every checked item right. */
  correct: boolean;
  /** One plain-English line, no grammar jargon. */
  feedback: string;
  checks: Check[];
}

/** Decides which of a card's items the answer got right. */
export interface Grader {
  name: string;
  grade(input: { transcript: string; card: AttemptCard }): Promise<Grade>;
}

/**
 * Optional one-call path: audio in, transcript and grade out. Cheaper and simpler
 * than transcribe-then-grade, but the model hears the clip knowing the answer, so
 * it may "hear" what was expected. Used only when AI_PROVIDER=gemini-audio.
 */
export interface AudioGrader {
  name: string;
  listen(input: { attemptId: string; audio: Buffer; audioType: string; card: AttemptCard }): Promise<{ transcript: string; grade: Grade }>;
}

export interface Providers {
  transcriber: Transcriber;
  grader: Grader;
  /** Writes phrase and sentence cards from card specs. Same provider as the grader. */
  writer: CardWriter;
  audioGrader?: AudioGrader;
}
