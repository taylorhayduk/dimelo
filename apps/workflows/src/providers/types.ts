import type { AttemptCard } from "@dimelo/db";

/** Turns a short audio clip into text. */
export interface Transcriber {
  /** Recorded on every fact as part of `grader`, e.g. "fake@1". */
  name: string;
  transcribe(input: {
    attemptId: string;
    audio: Buffer;
    audioType: string;
    /** What the learner was asked, so a fake can simulate an answer. Real providers ignore it. */
    card: AttemptCard;
  }): Promise<string>;
}

/** One checked item in an answer. */
export interface Check {
  itemId: string;
  skill: string;
  correct: boolean;
  errorTags: string[];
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

export interface Providers {
  transcriber: Transcriber;
  grader: Grader;
}
