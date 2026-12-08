import { describe, expect, it } from "vitest";
import { current, isOver, reduce, review, startSession, type SessionState } from "../src/session.js";

const deck = ["a", "b", "c", "d", "e", "f"].map((itemId, i) => ({ itemId, kind: i < 2 ? "probe" : "review" }));
const answer = (s: SessionState) => reduce(s, { type: "answered", seq: current(s)!.seq });

describe("practice session", () => {
  it("moves on as soon as you answer; the card waits as pending", () => {
    let s = startSession(deck);
    s = answer(s);
    expect(current(s)!.itemId).toBe("b");
    expect(s.status[0]).toBe("pending");
  });

  it("a miss that lands later brings the item back a few cards on, with a notice", () => {
    let s = startSession(deck);
    s = answer(answer(s)); // a, b answered; c on screen
    s = reduce(s, { type: "graded", seq: 1, correct: true });
    s = reduce(s, { type: "graded", seq: 0, correct: false, explanation: "casa is feminine" }); // out of order
    expect(s.notices).toEqual([{ kind: "missed", seq: 0, itemId: "a", retrySeq: 6, explanation: "casa is feminine" }]);
    expect(s.queue.map((c) => c.itemId)).toEqual(["a", "b", "c", "d", "e", "a", "f"]);
    expect(s.queue[5].retry).toBe(true);
  });

  it("retries once only, and ignores duplicate grades", () => {
    let s = startSession(deck);
    s = answer(s);
    s = reduce(s, { type: "graded", seq: 0, correct: false });
    s = reduce(s, { type: "graded", seq: 0, correct: false });
    expect(s.queue).toHaveLength(7);
    while (current(s)?.itemId !== "a") s = answer(s);
    const retrySeq = current(s)!.seq;
    s = answer(s);
    s = reduce(s, { type: "graded", seq: retrySeq, correct: false });
    expect(s.queue).toHaveLength(7);
    expect(s.notices.at(-1)!.retrySeq).toBeNull();
  });

  it("'I don't know' is an instant miss, re-queued without waiting for a grade", () => {
    let s = startSession(deck);
    s = reduce(s, { type: "skipped", seq: 0 });
    expect(s.status[0]).toBe("skipped");
    expect(s.queue.filter((c) => c.itemId === "a")).toHaveLength(2);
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
    s = reduce(s, { type: "graded", seq: 1, correct: false }); // probe unknown -> retry
    s = reduce(s, { type: "graded", seq: 2, correct: false }); // review missed -> retry
    while (!isOver(s)) s = answer(s);
    const retryB = s.queue.find((c) => c.retry && c.itemId === "b")!.seq;
    s = reduce(s, { type: "graded", seq: retryB, correct: true });
    const r = review(s);
    expect(r.recovered).toEqual(["b"]);
    expect(r.stillWrong).toEqual(["c"]); // retry still pending
    expect(r.foundKnown).toEqual(["a"]);
    expect(r.foundUnknown).toEqual(["b"]);
    expect(r.pending).toBe(4); // d, e, f and c's retry
  });
});
