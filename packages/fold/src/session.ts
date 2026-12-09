// One practice session, as a pure reducer the browser (or a test) can drive.
//
// prompt -> answer -> next, straight away. Grades arrive later, in any order. When a
// miss lands, a correction card is shuffled in right after the card on screen: the
// English, what you said, and the right Spanish, with a "Got it" button. Pressing it
// marks the correction seen and puts the item back in the queue a few cards later, to
// be tested again from memory (one retry per item). Seeing the answer, then having to
// produce it minutes later, is what makes it stick. The end-of-session review is
// short: just what's still wrong, plus what the probes found.

export interface SessionCard {
  /** Position-independent id for this showing of the card. */
  seq: number;
  itemId: string;
  kind: string;
  /** True for the in-session second try after a miss. */
  retry: boolean;
  /** Set on a correction card: which showing it corrects, and the grader's line. */
  correction?: { of: number; explanation?: string };
}

/** Test cards: upcoming -> pending -> correct | missed, or upcoming -> skipped. Correction cards: upcoming -> seen. */
export type CardStatus = "upcoming" | "pending" | "correct" | "missed" | "skipped" | "seen";

export interface SessionState {
  queue: SessionCard[];
  /** Index into queue of the card on screen. queue.length means the session is over. */
  position: number;
  status: Record<number, CardStatus>;
  nextSeq: number;
}

export type SessionEvent =
  | { type: "answered"; seq: number }
  /** "I don't know": counts as a miss right away, no grading needed. Speeds up probing a lot. */
  | { type: "skipped"; seq: number }
  | { type: "graded"; seq: number; correct: boolean; explanation?: string }
  /** "Got it" on a correction card. */
  | { type: "acknowledged"; seq: number }
  /** More cards for this round (written while you practise): they join the end of the queue. */
  | { type: "added"; cards: readonly { itemId: string; kind: string }[] };

export const SESSION = {
  /** After "Got it", the item comes back as this many-th test card from then (corrections don't count). */
  retryGap: 3,
} as const;

export function startSession(cards: readonly { itemId: string; kind: string }[]): SessionState {
  const queue = cards.map((c, i) => ({ seq: i, itemId: c.itemId, kind: c.kind, retry: false }));
  return { queue, position: 0, status: Object.fromEntries(queue.map((c) => [c.seq, "upcoming" as CardStatus])), nextSeq: queue.length };
}

export const current = (s: SessionState): SessionCard | undefined => s.queue[s.position];
export const isOver = (s: SessionState) => s.position >= s.queue.length;

export function reduce(s: SessionState, ev: SessionEvent): SessionState {
  if (ev.type === "added") {
    const fresh = ev.cards.map((c, i) => ({ seq: s.nextSeq + i, itemId: c.itemId, kind: c.kind, retry: false }));
    return {
      ...s,
      queue: [...s.queue, ...fresh],
      nextSeq: s.nextSeq + fresh.length,
      status: { ...s.status, ...Object.fromEntries(fresh.map((c) => [c.seq, "upcoming" as CardStatus])) },
    };
  }
  const idx = s.queue.findIndex((c) => c.seq === ev.seq);
  if (idx < 0) return s;
  const card = s.queue[idx];
  const advance = (status: CardStatus): SessionState =>
    ({ ...s, position: Math.max(s.position, idx + 1), status: { ...s.status, [ev.seq]: status } });
  switch (ev.type) {
    case "answered": {
      if (card.correction || s.status[ev.seq] !== "upcoming") return s;
      return advance("pending");
    }
    case "skipped": {
      if (card.correction || s.status[ev.seq] !== "upcoming") return s;
      // The correction is the very next card: you asked for the answer.
      return correct(advance("skipped"), card, undefined, true);
    }
    case "graded": {
      if (s.status[ev.seq] !== "pending") return s; // duplicate or late redelivery
      const next = { ...s, status: { ...s.status, [ev.seq]: (ev.correct ? "correct" : "missed") as CardStatus } };
      return ev.correct ? next : correct(next, card, ev.explanation, false);
    }
    case "acknowledged": {
      if (!card.correction || s.status[ev.seq] !== "upcoming") return s;
      return requeue(advance("seen"), card);
    }
  }
}

/** Shuffle a correction card in, right after the card on screen (or as the next card). */
function correct(s: SessionState, card: SessionCard, explanation: string | undefined, next: boolean): SessionState {
  // Once the last card is done the review covers it: no cards appear after the end.
  if (s.position >= s.queue.length) return s;
  const fix: SessionCard = { seq: s.nextSeq, itemId: card.itemId, kind: card.kind, retry: false, correction: { of: card.seq, explanation } };
  // After any corrections already waiting there, so they come in the order of the misses.
  let at = next ? s.position : s.position + 1;
  if (!next) while (s.queue[at]?.correction) at++;
  return {
    ...s,
    queue: [...s.queue.slice(0, at), fix, ...s.queue.slice(at)],
    nextSeq: s.nextSeq + 1,
    status: { ...s.status, [fix.seq]: "upcoming" },
  };
}

/** After "Got it": test the item again a few cards on, once per session. */
function requeue(s: SessionState, fix: SessionCard): SessionState {
  const missed = s.queue.find((c) => c.seq === fix.correction!.of)!;
  if (missed.retry || s.queue.some((c) => c.retry && c.itemId === fix.itemId)) return s;
  const retry: SessionCard = { seq: s.nextSeq, itemId: fix.itemId, kind: fix.kind, retry: true };
  // Count test cards only: other corrections in between don't make the gap.
  let at = s.position;
  for (let tests = 0; at < s.queue.length && tests < SESSION.retryGap - 1; at++) if (!s.queue[at].correction) tests++;
  return {
    ...s,
    queue: [...s.queue.slice(0, at), retry, ...s.queue.slice(at)],
    nextSeq: s.nextSeq + 1,
    status: { ...s.status, [retry.seq]: "upcoming" },
  };
}

export interface Review {
  /** Missed and not yet recovered (retry also missed, never retried, or still pending). Short on purpose. */
  stillWrong: string[];
  /** Missed, then right on the retry. */
  recovered: string[];
  /** Probes answered right first time: words you already knew, now on the map. */
  foundKnown: string[];
  /** Probes missed: new words to learn, now on the map too. */
  foundUnknown: string[];
  correct: number;
  answered: number;
  /** Grades still on their way. The review updates as they land. */
  pending: number;
}

export function review(s: SessionState): Review {
  const byItem = new Map<string, SessionCard[]>();
  for (const c of s.queue) if (!c.correction) byItem.set(c.itemId, [...(byItem.get(c.itemId) ?? []), c]);
  const r: Review = { stillWrong: [], recovered: [], foundKnown: [], foundUnknown: [], correct: 0, answered: 0, pending: 0 };
  for (const [itemId, cards] of byItem) {
    const st = cards.map((c) => s.status[c.seq]);
    for (const x of st) {
      if (x === "pending") r.pending++;
      if (x === "correct") r.correct++;
      if (x !== "upcoming") r.answered++;
    }
    const first = st[0];
    const last = st[st.length - 1];
    const firstMissed = first === "missed" || first === "skipped";
    if (firstMissed && last === "correct") r.recovered.push(itemId);
    else if (firstMissed) r.stillWrong.push(itemId);
    if (cards[0].kind === "probe") {
      if (first === "correct") r.foundKnown.push(itemId);
      else if (firstMissed) r.foundUnknown.push(itemId);
    }
  }
  return r;
}
