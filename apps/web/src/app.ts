import express, { type NextFunction, type Request, type RequestHandler, type Response } from "express";
import type pg from "pg";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import {
  countAttempts, createAttempt, createLesson, createRound, getLesson, latestLesson, saveLessonResult, setLessonRun, getCard, getRound, insertCards, listCards, markCorrectionSeen, resetRounds, hasHistory, listAttempts, listFacts, listRegradable, placementTallies, resetAttempts,
  resetFacts, type Attempt, type Lesson, type AttemptCard, type FactInput, type StoredCard,
} from "@dimelo/db";
import {
  cardPrompt, cardRecord, corpora, corpusOf, DEFAULT_CORPUS, getItem, getPlacementSentence, LEVELS, normalizeAnswer,
  isRegular, placementPlan, TENSE_OF, validateFact, wordCard, type Level,
} from "@dimelo/corpus";
import { ACTIVE, foldMastery, levelOf, planRound, schedule, type CardSpec, type RoundSettings } from "@dimelo/fold";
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
  /** A flow run's status, so a failed or stuck lesson run shows on the page. Optional in tests. */
  getFlowRun?: (runId: string) => Promise<{ status: string; error?: string } | null>;
  /** How long a round waits for its written cards before word cards fill in. Default ROUND_WAIT_MS. */
  roundWaitMs?: number;
};

/** Longest audio clip accepted for one answer. A spoken sentence is a few seconds of Opus: tens of KB. */
const MAX_CLIP = "5mb";

type Authed = Request & { user: SessionUser };

export function createApp({ pool, getUser, authHandler, startTask, startFlow, getFlowRun, roundWaitMs = ROUND_WAIT_MS }: AppDeps) {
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

  // "Reset my ledger": facts, the attempts inbox and practice rounds, so / offers the placement again.
  app.post("/api/ledger/reset", requireUser, async (req, res) => {
    const userId = (req as Authed).user.id;
    res.json({ deleted: await resetFacts(pool, userId), attempts: await resetAttempts(pool, userId), rounds: await resetRounds(pool, userId) });
  });

  // ---- Practice rounds: one card writer for every kind of practice ----------------

  // Start a round. Settings: direction (en-es | es-en | both), focus (mix | weak |
  // drill, with drill = a grammar id), size. planRound turns them into card specs;
  // single-word cards are written here and returned at once, and the phrase and
  // sentence cards are written by the generateCards task, which the page polls
  // for. The learner starts on the first card straight away.
  app.post("/api/rounds", requireUser, async (req, res) => {
    const userId = (req as Authed).user.id;
    const settings = roundSettings(req.body ?? {});
    if (typeof settings === "string") return void res.status(400).json({ error: settings });
    const [facts, tallies, attempts] = await Promise.all([
      listFacts(pool, userId), placementTallies(pool, userId), listAttempts(pool, userId, { kind: "practice", limit: 200 }),
    ]);
    // What you were just asked rests, so a new round isn't the last one again (facts lag behind grading).
    const recent = attempts.flatMap((a) => a.card.items.map((i) => ({ itemId: i.itemId, at: a.createdAt, graded: a.status === "graded" })));
    let specs: CardSpec[];
    try {
      specs = planRound(corpora[DEFAULT_CORPUS], facts, new Date(), settings, { canDrill: canDrill(), recent }).specs;
    } catch (err) {
      if (err instanceof RangeError) return void res.status(400).json({ error: err.message });
      throw err;
    }
    const learnerLevel = placementLevel(tallies as LevelTally[]).level;
    const round = await createRound(pool, { userId, settings: { ...settings, learnerLevel }, specs });
    const words = specs.flatMap((s) => {
      const card = s.length === "word" ? wordCard(s.targets[0], s.direction) : undefined;
      return card ? [{ position: s.position, card: cardRecord(card, s, "word@1") }] : [];
    });
    await insertCards(pool, round, words);
    if (words.length < specs.length) {
      try {
        await startTask("generateCards", [{ roundId: round.id }]);
      } catch (err) {
        // Nothing will write them: plain word cards now, so the round still works.
        console.warn(`generateCards didn't start: ${(err as Error).message}`);
        await writeFallbacks(round.id, userId, specs);
      }
    }
    res.status(201).json(await roundView(round.id, specs.length));
  });

  // The round's cards so far. The page polls this while phrase and sentence cards
  // are being written. If the writer hasn't finished after ROUND_WAIT_MS, the
  // missing positions get plain word cards, so a round never waits forever.
  app.get("/api/rounds/:id", requireUser, async (req, res) => {
    const userId = (req as Authed).user.id;
    const round = await getRound(pool, String(req.params.id).slice(0, 64), userId).catch(() => undefined);
    if (!round) return void res.status(404).json({ error: "No such round." });
    if (Date.now() - round.createdAt.getTime() >= roundWaitMs) await writeFallbacks(round.id, userId, round.specs as unknown as CardSpec[]);
    res.json(await roundView(round.id, round.specs.length));
  });

  // What a verb drill can drill: grammar points about a verb form (a tense or a
  // mood), with whether you've unlocked each one (its prerequisites known).
  app.get("/api/drills", requireUser, async (req, res) => {
    const mastery = foldMastery(await listFacts(pool, (req as Authed).user.id));
    const known = (id: string) => levelOf(mastery, id) >= ACTIVE;
    const keyless = canDrill() !== undefined;
    res.json(drillable
      .filter((g) => !keyless || g.id in TENSE_OF)
      .map((g) => ({ id: g.id, title: g.title, level: g.level, unlocked: g.prerequisites.every(known) })));
  });

  async function writeFallbacks(roundId: string, userId: string, specs: CardSpec[]) {
    const have = new Set((await listCards(pool, roundId)).map((c) => c.position));
    const cards = specs.filter((s) => !have.has(s.position)).flatMap((s) => {
      const card = wordCard(s.targets[0], s.direction);
      return card ? [{ position: s.position, card: cardRecord(card, s, "fallback@1") }] : [];
    });
    await insertCards(pool, { id: roundId, userId }, cards);
  }

  async function roundView(roundId: string, total: number) {
    const cards = await listCards(pool, roundId);
    return { roundId, total, done: cards.length >= total, cards: cards.map(cardView) };
  }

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
    const found = await cardFor(pool, userId, cardId);
    if (!found) return void res.status(400).json({ error: `Unknown cardId ${JSON.stringify(cardId)}` });
    const context = answerContext(fields);
    if (typeof context === "string") return void res.status(400).json({ error: context });
    const { why, ...how } = context;
    const corpusVersion = corpora[corpusOf(found.card.items[0]?.itemId ?? cardId)]?.manifest.version ?? null;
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

  // The lesson agent. POST starts a buildLesson flow with the lesson id only and
  // returns at once; the page polls GET until the agent has written it.
  app.post("/api/lessons", requireUser, async (req, res) => {
    const userId = (req as Authed).user.id;
    const latest = await latestLesson(pool, userId);
    if (latest?.status === "writing" && Date.now() - new Date(latest.createdAt).getTime() < 5 * 60_000) {
      return void res.status(202).json(lessonView(latest)); // one at a time
    }
    const lesson = await createLesson(pool, userId);
    try {
      const { flowRunId } = await startFlow("buildLesson", [lesson.id], { idempotencyKey: lesson.id });
      await setLessonRun(pool, lesson.id, flowRunId);
    } catch (err) {
      await saveLessonResult(pool, { lessonId: lesson.id, error: `The workflow run didn't start: ${(err as Error).message}`, trace: [], model: "none" });
      throw err;
    }
    res.status(202).json(lessonView((await getLesson(pool, lesson.id))!));
  });

  app.get("/api/lessons/latest", requireUser, async (req, res) => {
    const lesson = await latestLesson(pool, (req as Authed).user.id);
    res.json(lesson ? lessonView(await checkLesson(lesson)) : null);
  });

  app.get("/api/lessons/:id", requireUser, async (req, res) => {
    const lesson = await getLesson(pool, String(req.params.id), (req as Authed).user.id);
    if (!lesson) return void res.status(404).json({ error: "No such lesson." });
    res.json(lessonView(await checkLesson(lesson)));
  });

  /**
   * A lesson still "writing": ask Render how its run is doing. A run that failed
   * outside our catch (a crash, a workflow limit, a deploy without buildLesson) or
   * that never started is recorded as failed, with the reason, so the page stops
   * waiting and says what to check.
   */
  async function checkLesson(lesson: Lesson): Promise<Lesson> {
    if (lesson.status !== "writing") return lesson;
    const age = Date.now() - new Date(lesson.createdAt).getTime();
    let reason: string | null = null;
    if (lesson.runId && getFlowRun && age > 5_000) {
      const run = await getFlowRun(lesson.runId).catch((err: Error) => ({ status: "unknown", error: err.message }));
      if (run && ["failed", "canceled"].includes(run.status)) reason = `The workflow run ${lesson.runId} ${run.status}: ${run.error ?? "no error message"}`;
      else if (run && run.status === "pending" && age > LESSON_START_MS) {
        reason = `The workflow run ${lesson.runId} hasn't started after ${LESSON_START_MS / 1000} s. In the Render Dashboard, check that dimelo-workflows' latest deploy is live and lists the buildLesson task.`;
      }
    }
    if (!reason && age > LESSON_GIVE_UP_MS) reason = `No lesson after ${LESSON_GIVE_UP_MS / 60_000} minutes${lesson.runId ? ` (run ${lesson.runId})` : ""}. Check the run in dimelo-workflows in the Render Dashboard.`;
    if (!reason) return lesson;
    await saveLessonResult(pool, { lessonId: lesson.id, error: reason, trace: [], model: "none" });
    return (await getLesson(pool, lesson.id))!;
  }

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

/** How long a round waits for its written cards before plain word cards fill the gaps. */
export const ROUND_WAIT_MS = 30_000;

/**
 * Which verbs the card writer can drill. The keyless writer (AI_PROVIDER=fake, the
 * default) conjugates regular verbs in a few tenses only; a model can do any. The
 * web service and the workflow share the dimelo-ai env group, so they agree on
 * AI_PROVIDER. The web service never calls a model and holds no AI keys.
 */
function canDrill(): ((verbId: string, grammarId: string) => boolean) | undefined {
  const provider = process.env.AI_PROVIDER?.trim() || "fake";
  if (provider !== "fake") return undefined;
  return (verbId, grammarId) => grammarId in TENSE_OF && isRegular(getItem(verbId)?.type === "vocab" ? (getItem(verbId) as { lemma: string }).lemma : "");
}

/** Grammar points a verb drill can drill: about a verb's form, in tense, aspect or mood. */
const drillable = corpora[DEFAULT_CORPUS].grammar.filter((g) =>
  g.skills.includes("form") && g.errorTags.some((t) => ["tense", "aspect", "mood"].includes(t.split(":")[1])));

function roundSettings(b: Record<string, unknown>): RoundSettings | string {
  const direction = b.direction ?? "en-es";
  if (direction !== "en-es" && direction !== "es-en" && direction !== "both") return 'direction must be "en-es", "es-en" or "both".';
  const focus = b.focus ?? "mix";
  if (focus !== "mix" && focus !== "weak" && focus !== "drill") return 'focus must be "mix", "weak" or "drill".';
  if (focus === "drill" && !drillable.some((g) => g.id === b.drill)) return "A drill needs drill: one of the ids from GET /api/drills.";
  const size = Math.min(Math.max(Number(b.size ?? 20) || 20, 1), 50);
  return { direction, focus, size, ...(focus === "drill" ? { drill: String(b.drill) } : {}) };
}

/** A written card as the page sees it. The answer is included: it's shown after a miss. */
function cardView(c: StoredCard) {
  const k = c.card as AttemptCard & { reason?: unknown };
  return {
    id: c.id, position: c.position, kind: k.why, reason: k.reason ?? null, direction: k.direction ?? "en-es", length: k.length ?? "word",
    prompt: k.prompt, answer: k.reference ?? "", hint: k.hint ?? null, writer: k.writer ?? null, targets: k.items.map((i) => i.itemId),
  };
}

/**
 * What an answer to `cardId` is graded against: a written card (by its id, only
 * the owner's), a placement sentence, or a corpus item id (the older deck cards).
 */
async function cardFor(pool: pg.Pool, userId: string, cardId: string): Promise<{ kind: "placement" | "practice"; cardId: string; card: AttemptCard } | undefined> {
  const written = await getCard(pool, cardId, userId);
  if (written) return { kind: "practice", cardId, card: written.card };
  return corpusCard(cardId);
}

function corpusCard(cardId: string): { kind: "placement" | "practice"; cardId: string; card: AttemptCard } | undefined {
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

const LESSON_START_MS = 60_000;
const LESSON_GIVE_UP_MS = 6 * 60_000; // the flow's timeout is 5 minutes

/** What the lesson page needs; the user id stays on the server. */
function lessonView(l: Lesson) {
  return { id: l.id, status: l.status, markdown: l.markdown, error: l.error, trace: l.trace, model: l.model, runId: l.runId, createdAt: l.createdAt, finishedAt: l.finishedAt };
}
