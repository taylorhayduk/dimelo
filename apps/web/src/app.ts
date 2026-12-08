import express, { type NextFunction, type Request, type RequestHandler, type Response } from "express";
import type pg from "pg";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import {
  countAttempts, createAttempt, markCorrectionSeen, hasHistory, listAttempts, listFacts, listRegradable, placementTallies, resetAttempts,
  resetFacts, type Attempt, type AttemptCard, type FactInput,
} from "@dimelo/db";
import {
  cardPrompt, corpora, corpusOf, DEFAULT_CORPUS, getItem, getPlacementSentence, LEVELS, normalizeAnswer,
  placementPlan, validateFact, type Level,
} from "@dimelo/corpus";
import { schedule } from "@dimelo/fold";
import { corpusMap, demoFacts, progressFor } from "./progress.js";
import { placementLevel, type LevelTally } from "./placement.js";
import { startGrading } from "./grading.js";
import { WorkflowsUnreachableError, type startFlow as StartFlow, type startTask as StartTask } from "./workflows.js";

export type SessionUser = { id: string; email?: string; name?: string };

/**
 * Everything the app talks to, passed in. server.ts wires the real ones
 * (Postgres, Better Auth, the Workflows SDK); tests pass a throwaway database,
 * a fake user lookup and a recording startTask.
 */
export type AppDeps = {
  pool: pg.Pool;
  /** Who is signed in for this request, or null. */
  getUser: (req: Request) => Promise<SessionUser | null>;
  /** Mounted at /api/auth/*. Omit in tests that fake getUser. */
  authHandler?: RequestHandler;
  startTask: typeof StartTask;
  startFlow: typeof StartFlow;
};

/** Longest audio clip accepted for one answer. A spoken sentence is a few seconds of Opus: tens of KB. */
const MAX_CLIP = "5mb";

type Authed = Request & { user: SessionUser };

export function createApp({ pool, getUser, authHandler, startTask, startFlow }: AppDeps) {
  const app = express();

  // Better Auth must be mounted before express.json(): it reads the raw body itself.
  if (authHandler) app.all("/api/auth/*splat", authHandler);
  app.use(express.json());

  // The front door: sign in first; a brand-new learner takes the placement; everyone
  // else lands on their progress. Registered before the static files on purpose.
  app.get("/", async (req, res) => {
    const user = await getUser(req);
    if (!user) return void res.redirect(302, "/login");
    res.redirect(302, (await hasHistory(pool, user.id)) ? "/progress" : "/welcome");
  });

  // extensions: /progress and /architecture serve progress.html and architecture.html.
  app.use(express.static(new URL("../public/", import.meta.url).pathname, { extensions: ["html"] }));

  // The practice page runs the same session reducer the tests drive: session.ts with
  // its types stripped (it has no imports), so there's no bundler and no second copy.
  const sessionJs = stripTypeScriptTypes(readFileSync(new URL("session.ts", import.meta.resolve("@dimelo/fold")), "utf8"));
  app.get("/js/session.js", (_req, res) => {
    res.type("text/javascript").set("Cache-Control", "no-cache").send(sessionJs);
  });

  app.get("/healthz", async (_req, res) => {
    await pool.query("SELECT 1");
    res.json({ ok: true });
  });

  async function requireUser(req: Request, res: Response, next: NextFunction) {
    const user = await getUser(req);
    if (!user) return void res.status(401).json({ error: "Sign in first." });
    (req as Authed).user = user;
    next();
  }

  app.get("/api/me", requireUser, (req, res) => {
    res.json((req as Authed).user);
  });

  // The corpus is versioned JSON loaded in code, not a table.
  // The corpus is thousands of items, so this pages: ?level=A1&limit=100&offset=0.
  app.get("/api/vocab", (req, res) => {
    const { manifest, vocab } = corpora[DEFAULT_CORPUS];
    const level = req.query.level;
    if (level !== undefined && !LEVELS.includes(level as Level)) {
      return void res.status(400).json({ error: `level must be one of ${LEVELS.join(", ")}` });
    }
    const limit = Math.min(Math.max(Number(req.query.limit ?? 100) || 100, 1), 500);
    const offset = Math.max(Number(req.query.offset ?? 0) || 0, 0);
    const matching = level ? vocab.filter((i) => i.level === level) : vocab;
    res.json({
      corpus: manifest.id,
      version: manifest.version,
      total: matching.length,
      limit,
      offset,
      items: matching.slice(offset, offset + limit),
    });
  });

  // Record a correct/incorrect use of a word. The web service doesn't write the ledger
  // itself: it hands the fact to a workflow run and returns 202 right away.
  app.post("/api/facts", requireUser, async (req, res) => {
    const { itemId, skill = "recall", correct, errorTags = [], answer, prompt } = req.body ?? {};
    if (typeof itemId !== "string" || typeof correct !== "boolean") {
      return void res.status(400).json({ error: "Body needs itemId (string) and correct (boolean)." });
    }
    const problem = validateFact({ itemId, skill, errorTags });
    if (problem) return void res.status(400).json({ error: problem });

    // A hand-recorded attempt with one fact. The grader will write several per attempt.
    const attemptId = randomUUID();
    const fact: FactInput = {
      userId: (req as Authed).user.id, attemptId, itemId, skill, correct, errorTags,
      corpusVersion: corpora[corpusOf(itemId)].manifest.version,
      source: "typed", grader: "manual", answer, prompt,
    };
    const run = await startTask("recordFacts", [[fact]]);
    res.status(202).json({ taskRunId: run.taskRunId, attemptId });
  });

  // The static half of the progress page: every word and grammar point, once. Cacheable.
  app.get("/api/corpus/map", (_req, res) => {
    res.set("Cache-Control", "public, max-age=3600").json(corpusMap);
  });

  // The user's half: fold their facts into levels and estimates. ?demo=1 folds a
  // simulated learner instead (no sign-in, nothing stored), for the demo and screenshots.
  app.get("/api/progress", async (req, res, next) => {
    if (req.query.demo !== undefined) return void res.json({ demo: true, ...progressFor(demoFacts()) });
    next();
  }, requireUser, async (req, res) => {
    const userId = (req as Authed).user.id;
    const [facts, tallies] = await Promise.all([listFacts(pool, userId), placementTallies(pool, userId)]);
    // The placement level anchors the vocab estimate's prior, so a 25-word placement
    // reads as its level with a wide range instead of extrapolating from a few words.
    res.json({ demo: false, ...progressFor(facts, placementLevel(tallies as LevelTally[]).level) });
  });

  app.get("/api/facts", requireUser, async (req, res) => {
    res.json(await listFacts(pool, (req as Authed).user.id));
  });

  // The next deck, computed in-process from the fold: it's a pure function of the
  // user's facts and the time, so starting a session never waits on a workflow run.
  // ?size=20 (1-50), ?exclude=id,id for cards already queued in the open session.
  app.get("/api/deck", requireUser, async (req, res) => {
    const size = Math.min(Math.max(Number(req.query.size ?? 20) || 20, 1), 50);
    const exclude = new Set(String(req.query.exclude ?? "").split(",").filter(Boolean));
    const facts = await listFacts(pool, (req as Authed).user.id);
    const plan = schedule(corpora[DEFAULT_CORPUS], facts, new Date(), { size, exclude });
    res.json({ ...plan, cards: plan.cards.map((c) => ({ ...c, ...cardPrompt(c.itemId)! })) });
  });

  // "Reset my ledger": facts and the attempts inbox, so / offers the placement again.
  app.post("/api/ledger/reset", requireUser, async (req, res) => {
    const userId = (req as Authed).user.id;
    res.json({ deleted: await resetFacts(pool, userId), attempts: await resetAttempts(pool, userId) });
  });

  // ---- Placement and answers ---------------------------------------------------

  // The placement script: words, then phrases, then sentences, each stage getting
  // harder. No self-rating: the graded answers place the learner. Answers aren't
  // sent: the grader has them.
  app.get("/api/placement", (_req, res) => {
    const set = corpora[DEFAULT_CORPUS].placement;
    if (!set) return void res.status(404).json({ error: "This corpus has no placement yet." });
    res.json({
      title: set.title,
      sentences: placementPlan().map(({ id, stage, level, en }) => ({ id, stage, level, en })),
    });
  });

  // One answer to one card. Typed: JSON { cardId, answer }. Spoken: the raw clip as
  // the body (Content-Type audio/*) with ?cardId=. "I don't know": { cardId,
  // outcome: "dont_know" } with no answer. How it was given rides along (JSON fields,
  // or query params for a clip): latencyMs, hintUsed, shownAt, why. The answer is
  // stored as an attempt, the gradeAnswer flow is started with the attempt's id
  // (never the audio), and the response is 202 right away: the learner never waits.
  app.post("/api/attempts", requireUser, express.raw({ type: "audio/*", limit: MAX_CLIP }), async (req, res) => {
    const userId = (req as Authed).user.id;
    const spoken = Buffer.isBuffer(req.body);
    const fields: Record<string, unknown> = spoken ? (req.query as Record<string, unknown>) : (req.body ?? {});
    const cardId = String(fields.cardId ?? "");
    const found = cardFor(cardId);
    if (!found) return void res.status(400).json({ error: `Unknown cardId ${JSON.stringify(cardId)}` });
    const context = answerContext(fields);
    if (typeof context === "string") return void res.status(400).json({ error: context });
    const { why, ...how } = context;
    const corpusVersion = corpora[corpusOf(cardId)]?.manifest.version ?? null;
    const base = { userId, ...found, card: why ? { ...found.card, why } : found.card, ...how, corpusVersion };

    let attempt: Attempt;
    if (how.outcome === "dont_know") {
      attempt = await createAttempt(pool, { ...base, source: fields.source === "spoken" ? "spoken" : "typed", outcome: "dont_know" });
    } else if (spoken) {
      if (!req.body.length) return void res.status(400).json({ error: "The audio clip is empty." });
      attempt = await createAttempt(pool, { ...base, source: "spoken", audio: req.body, audioType: req.get("content-type")! });
    } else {
      const answer = fields.answer;
      if (typeof answer !== "string") return void res.status(400).json({ error: "Body needs cardId and answer (string), or an audio/* clip." });
      attempt = await createAttempt(pool, { ...base, source: "typed", typedAnswer: answer.slice(0, 1000) });
    }

    const flowRunId = await startGrading(pool, startFlow, attempt);
    res.status(202).json({ attemptId: attempt.id, flowRunId, status: "pending" });
  });

  // "Got it" on a correction card: the learner read the right answer for this
  // attempt. Appends a correction_seen event (once); the retest is the page's job.
  app.post("/api/attempts/:id/seen", requireUser, async (req, res) => {
    const id = String(req.params.id);
    if (!/^[0-9a-f-]{36}$/i.test(id)) return void res.status(404).json({ error: "No such attempt." });
    const ok = await markCorrectionSeen(pool, (req as Authed).user.id, id);
    res.status(ok ? 201 : 200).json({ recorded: ok });
  });

  // Grade the caller's failed answers again, from what they saved (typed text or
  // audio). Nothing is re-recorded: each gets a new run and new events.
  app.post("/api/attempts/regrade", requireUser, async (req, res) => {
    const failed = await listRegradable(pool, (req as Authed).user.id);
    for (const a of failed) await startGrading(pool, startFlow, a);
    res.status(202).json({ started: failed.length });
  });

  // The caller's answers, newest first, with grading status: what the progress page
  // polls while the queue drains. ?kind=placement|practice.
  app.get("/api/attempts", requireUser, async (req, res) => {
    const userId = (req as Authed).user.id;
    const kind = req.query.kind === "placement" || req.query.kind === "practice" ? req.query.kind : undefined;
    const [counts, attempts] = await Promise.all([countAttempts(pool, userId), listAttempts(pool, userId, { kind, limit: 100 })]);
    res.json({
      counts,
      attempts: attempts.map((a) => ({
        id: a.id, kind: a.kind, cardId: a.cardId, prompt: a.card.prompt, level: a.card.level ?? null,
        source: a.source, status: a.status, correct: a.correct, feedback: a.feedback,
        transcript: a.transcript, createdAt: a.createdAt, gradedAt: a.gradedAt,
      })),
    });
  });

  // The placement estimate from whatever has been graded so far, plus how much is left.
  app.get("/api/placement/result", requireUser, async (req, res) => {
    const userId = (req as Authed).user.id;
    const [counts, tallies] = await Promise.all([countAttempts(pool, userId), placementTallies(pool, userId)]);
    res.json({ ...placementLevel(tallies as LevelTally[]), counts, done: counts.pending === 0 });
  });

  // Round trip web -> workflow run -> Postgres -> web. Used to check connectivity.
  app.get("/api/workflows/ping", async (_req, res) => {
    const run = await startTask("dbPing", []);
    const done = await run.get();
    res.json({ taskRunId: run.taskRunId, status: done.status, results: done.results });
  });

  app.use((err: Error & { type?: string }, _req: Request, res: Response, _next: NextFunction) => {
    if (err.type === "entity.too.large") return void res.status(413).json({ error: `Audio clips are capped at ${MAX_CLIP}.` });
    if (err instanceof WorkflowsUnreachableError) return void res.status(503).json({ error: err.message });
    console.error(err);
    res.status(500).json({ error: err.message });
  });

  return app;
}

/** Scheduler kinds a practice card's `why` can name, plus placement. */
const WHY = new Set(["review", "learn", "probe", "grammar", "retry"]);

/**
 * How an answer was given, from JSON fields or a clip's query params (all strings
 * there). Returns an error message for a malformed value. Everything is optional.
 */
function answerContext(f: Record<string, unknown>) {
  const outcome = f.outcome ?? "answered";
  if (outcome !== "answered" && outcome !== "dont_know") return 'outcome must be "answered" or "dont_know".';
  let latencyMs: number | null = null;
  if (f.latencyMs !== undefined && f.latencyMs !== "") {
    latencyMs = Math.round(Number(f.latencyMs));
    if (!Number.isFinite(latencyMs) || latencyMs < 0) return "latencyMs must be a number of milliseconds.";
    latencyMs = Math.min(latencyMs, 3_600_000);
  }
  const hintUsed = f.hintUsed === true || f.hintUsed === "true" || f.hintUsed === "1";
  let shownAt: Date | null = null;
  if (typeof f.shownAt === "string" && f.shownAt) {
    shownAt = new Date(f.shownAt);
    if (Number.isNaN(shownAt.getTime())) return "shownAt must be an ISO time.";
  }
  const why = typeof f.why === "string" && WHY.has(f.why) ? f.why : undefined;
  return { outcome: outcome as "answered" | "dont_know", latencyMs, hintUsed, shownAt, why };
}

/**
 * What an answer to `cardId` is graded against. Placement sentences carry their own
 * checks; a corpus item (a practice card) is checked for its answer text.
 */
function cardFor(cardId: string): { kind: "placement" | "practice"; cardId: string; card: AttemptCard } | undefined {
  const sentence = getPlacementSentence(cardId);
  if (sentence) {
    return { kind: "placement", cardId, card: { prompt: sentence.en, reference: sentence.es, level: sentence.level, why: "placement", items: sentence.items } };
  }
  const prompt = cardPrompt(cardId);
  if (!prompt) return undefined;
  const item = getItem(cardId)!;
  const skill = item.type === "vocab" ? "recall" : item.skills[0];
  return {
    kind: "practice", cardId,
    card: { prompt: prompt.prompt, reference: prompt.answer, level: item.level, items: [{ itemId: cardId, skill, expect: normalizeAnswer(prompt.answer) }] },
  };
}
