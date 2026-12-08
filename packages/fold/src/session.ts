// One practice session, as a pure reducer the browser (or a test) can drive.
//
// prompt -> speak -> next, straight away. Grades arrive later, in any order. When a
// miss lands, the learner sees a short "whoops" notice with the right answer, and the
// item comes back a few cards later in the same session (one retry). Getting it right
// minutes after seeing the answer is what makes it stick, and it's far better than
// finding out only at the end. The end-of-session review is short: just what's still
// wrong, plus what the probes found.

export interface SessionCard {
  /** Position-independent id for this showing of the card. */
  seq: number;
  itemId: string;
  kind: string;
  /** True for the in-session second try after a miss. */
  retry: boolean;
}

export type CardStatus = "upcoming" | "pending" | "correct" | "missed" | "skipped";

export interface Notice {
  kind: "missed";
  seq: number;
  itemId: string;
  /** Seq of the retry card, or null when the session had no room left for one. */
  retrySeq: number | null;
  explanation?: string;
}

export interface SessionState {
  queue: SessionCard[];
  /** Index into queue of the card on screen. queue.length means the session is over. */
  position: number;
  status: Record<number, CardStatus>;
  notices: Notice[];
  nextSeq: number;
}

export type SessionEvent =
  | { type: "answered"; seq: number }
  /** "I don't know": counts as a miss right away, no grading needed. Speeds up probing a lot. */
  | { type: "skipped"; seq: number }
  | { type: "graded"; seq: number; correct: boolean; explanation?: string };

export const SESSION = {
  /** A missed item comes back this many cards after the one on screen when the grade lands. */
  retryGap: 3,
} as const;

export function startSession(cards: readonly { itemId: string; kind: string }[]): SessionState {
  const queue = cards.map((c, i) => ({ seq: i, itemId: c.itemId, kind: c.kind, retry: false }));
  return { queue, position: 0, status: Object.fromEntries(queue.map((c) => [c.seq, "upcoming" as CardStatus])), notices: [], nextSeq: queue.length };
}

export const current = (s: SessionState): SessionCard | undefined => s.queue[s.position];
export const isOver = (s: SessionState) => s.position >= s.queue.length;

export function reduce(s: SessionState, ev: SessionEvent): SessionState {
  const idx = s.queue.findIndex((c) => c.seq === ev.seq);
  if (idx < 0) return s;
  const card = s.queue[idx];
  switch (ev.type) {
    case "answered": {
      if (s.status[ev.seq] !== "upcoming") return s;
      return { ...s, position: Math.max(s.position, idx + 1), status: { ...s.status, [ev.seq]: "pending" } };
    }
    case "skipped": {
      if (s.status[ev.seq] !== "upcoming") return s;
      const moved = { ...s, position: Math.max(s.position, idx + 1), status: { ...s.status, [ev.seq]: "skipped" as CardStatus } };
      return miss(moved, card);
    }
    case "graded": {
      if (s.status[ev.seq] !== "pending") return s; // duplicate or late redelivery
      const next = { ...s, status: { ...s.status, [ev.seq]: (ev.correct ? "correct" : "missed") as CardStatus } };
      return ev.correct ? next : miss(next, card, ev.explanation);
    }
  }
}

function miss(s: SessionState, card: SessionCard, explanation?: string): SessionState {
  const hasRetry = card.retry || s.queue.some((c) => c.retry && c.itemId === card.itemId);
  if (hasRetry) return { ...s, notices: [...s.notices, { kind: "missed", seq: card.seq, itemId: card.itemId, retrySeq: null, explanation }] };
  // Only re-queue while the session is running; after the last card the review covers it.
  if (s.position >= s.queue.length) {
    return { ...s, notices: [...s.notices, { kind: "missed", seq: card.seq, itemId: card.itemId, retrySeq: null, explanation }] };
  }
  const retry: SessionCard = { seq: s.nextSeq, itemId: card.itemId, kind: card.kind, retry: true };
  const at = Math.min(s.queue.length, s.position + SESSION.retryGap);
  const queue = [...s.queue.slice(0, at), retry, ...s.queue.slice(at)];
  return {
    ...s,
    queue,
    nextSeq: s.nextSeq + 1,
    status: { ...s.status, [retry.seq]: "upcoming" },
    notices: [...s.notices, { kind: "missed", seq: card.seq, itemId: card.itemId, retrySeq: retry.seq, explanation }],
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
  for (const c of s.queue) byItem.set(c.itemId, [...(byItem.get(c.itemId) ?? []), c]);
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
