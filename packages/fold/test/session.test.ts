import { describe, expect, it } from "vitest";
import { current, isOver, reduce, review, startSession, type SessionState } from "../src/session.js";

const deck = ["a", "b", "c", "d", "e", "f"].map((itemId, i) => ({ itemId, kind: i < 2 ? "probe" : "review" }));
const answer = (s: SessionState) => reduce(s, { type: "answered", seq: current(s)!.seq });
const gotIt = (s: SessionState) => reduce(s, { type: "acknowledged", seq: current(s)!.seq });
/** Answer test cards, press "Got it" on corrections, until the session ends. */
const finish = (s: SessionState) => { while (!isOver(s)) s = current(s)!.correction ? gotIt(s) : answer(s); return s; };
const items = (s: SessionState) => s.queue.map((c) => (c.correction ? `fix:${c.itemId}` : c.retry ? `retry:${c.itemId}` : c.itemId));

describe("practice session", () => {
  it("moves on as soon as you answer; the card waits as pending", () => {
    let s = startSession(deck);
    s = answer(s);
    expect(current(s)!.itemId).toBe("b");
    expect(s.status[0]).toBe("pending");
  });

  it("a miss that lands later shuffles a correction in after the card on screen", () => {
    let s = startSession(deck);
    s = answer(answer(s)); // a, b answered; c on screen
    s = reduce(s, { type: "graded", seq: 1, correct: true });
    s = reduce(s, { type: "graded", seq: 0, correct: false, explanation: "casa is feminine" }); // out of order
    expect(current(s)!.itemId).toBe("c"); // the card you're on doesn't change under you
    expect(items(s)).toEqual(["a", "b", "c", "fix:a", "d", "e", "f"]);
    expect(s.queue[3].correction).toEqual({ of: 0, explanation: "casa is feminine" });
  });

  it("'Got it' marks the correction seen and brings the item back to be tested a few cards on", () => {
    let s = startSession(deck);
    s = answer(s);
    s = reduce(s, { type: "graded", seq: 0, correct: false });
    s = answer(s); // b; the correction is next
    expect(current(s)!.correction).toBeTruthy();
    expect(reduce(s, { type: "answered", seq: current(s)!.seq })).toBe(s); // a correction isn't answered, only acknowledged
    const fix = current(s)!.seq;
    s = gotIt(s);
    expect(s.status[fix]).toBe("seen");
    expect(items(s)).toEqual(["a", "b", "fix:a", "c", "d", "retry:a", "e", "f"]);
  });

  it("tests again once only, and ignores duplicate grades", () => {
    let s = startSession(deck);
    s = answer(s);
    s = reduce(s, { type: "graded", seq: 0, correct: false });
    s = reduce(s, { type: "graded", seq: 0, correct: false });
    s = gotIt(answer(s));
    while (!current(s)!.retry) s = answer(s);
    const retrySeq = current(s)!.seq;
    s = answer(s);
    s = reduce(s, { type: "graded", seq: retrySeq, correct: false });
    expect(s.queue[s.position + 1].correction).toEqual({ of: retrySeq, explanation: undefined }); // still shown the answer
    s = gotIt(answer(s));
    expect(s.queue.filter((c) => c.retry)).toHaveLength(1); // but not tested a third time
  });

  it("'I don't know' shows the correction as the very next card, without waiting for a grade", () => {
    let s = startSession(deck);
    s = reduce(s, { type: "skipped", seq: 0 });
    expect(s.status[0]).toBe("skipped");
    expect(current(s)).toMatchObject({ itemId: "a", correction: { of: 0 } });
  });

  it("a miss after the last card goes to the review instead of the queue", () => {
    let s = startSession(deck);
    while (!isOver(s)) s = answer(s);
    s = reduce(s, { type: "graded", seq: 5, correct: false });
    expect(s.queue).toHaveLength(6);
    expect(review(s).stillWrong).toEqual(["f"]);
  });

  it("the review is short: still wrong, recovered, and what the probes found", () => {
    let s = startSession(deck);
    s = answer(answer(answer(s))); // a b c
    s = reduce(s, { type: "graded", seq: 0, correct: true }); // probe known
    s = reduce(s, { type: "graded", seq: 1, correct: false }); // probe unknown -> correction, retry
    s = reduce(s, { type: "graded", seq: 2, correct: false }); // review missed -> correction, retry
    s = finish(s);
    const retryB = s.queue.find((c) => c.retry && c.itemId === "b")!.seq;
    s = reduce(s, { type: "graded", seq: retryB, correct: true });
    const r = review(s);
    expect(r.recovered).toEqual(["b"]);
    expect(r.stillWrong).toEqual(["c"]); // retry still pending
    expect(r.foundKnown).toEqual(["a"]);
    expect(r.foundUnknown).toEqual(["b"]);
    expect(r.pending).toBe(4); // d, e, f and c's retry
    expect(r.answered).toBe(8); // corrections aren't answers
  });
});

describe("retest spacing", () => {
  it("counts test cards, not other corrections, when bringing an item back", () => {
    let s = startSession(deck);
    s = answer(answer(s)); // a, b; c on screen
    s = reduce(s, { type: "graded", seq: 0, correct: false });
    s = reduce(s, { type: "graded", seq: 1, correct: false });
    s = answer(s); // c
    expect(items(s).slice(s.position)).toEqual(["fix:a", "fix:b", "d", "e", "f"]); // in the order of the misses
    s = gotIt(s);
    expect(items(s).slice(s.position)).toEqual(["fix:b", "d", "e", "retry:a", "f"]);
  });
});

describe("cards written while you practise", () => {
  it("join the end of the queue, and reopen a session that had run out", () => {
    let s = startSession(deck.slice(0, 2));
    s = answer(answer(s));
    expect(isOver(s)).toBe(true);
    s = reduce(s, { type: "added", cards: [{ itemId: "x", kind: "review" }, { itemId: "y", kind: "learn" }] });
    expect(isOver(s)).toBe(false);
    expect(current(s)).toMatchObject({ itemId: "x", seq: 2, retry: false });
    expect(s.status[3]).toBe("upcoming");
  });
});
