import express, { type NextFunction, type Request, type RequestHandler, type Response } from "express";
import type pg from "pg";
import { randomUUID } from "node:crypto";
import { listFacts, resetFacts, type FactInput } from "@dimelo/db";
import { cardPrompt, corpora, corpusOf, DEFAULT_CORPUS, LEVELS, validateFact, type Level } from "@dimelo/corpus";
import { schedule } from "@dimelo/fold";
import { corpusMap, demoFacts, progressFor } from "./progress.js";
import { WorkflowsUnreachableError, type startTask as StartTask } from "./workflows.js";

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
};

type Authed = Request & { user: SessionUser };

export function createApp({ pool, getUser, authHandler, startTask }: AppDeps) {
  const app = express();

  // Better Auth must be mounted before express.json(): it reads the raw body itself.
  if (authHandler) app.all("/api/auth/*splat", authHandler);
  app.use(express.json());
  // extensions: /progress and /architecture serve progress.html and architecture.html.
  app.use(express.static(new URL("../public/", import.meta.url).pathname, { extensions: ["html"] }));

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
    res.json({ demo: false, ...progressFor(await listFacts(pool, (req as Authed).user.id)) });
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

  app.post("/api/ledger/reset", requireUser, async (req, res) => {
    res.json({ deleted: await resetFacts(pool, (req as Authed).user.id) });
  });

  // Round trip web -> workflow run -> Postgres -> web. Used to check connectivity.
  app.get("/api/workflows/ping", async (_req, res) => {
    const run = await startTask("dbPing", []);
    const done = await run.get();
    res.json({ taskRunId: run.taskRunId, status: done.status, results: done.results });
  });

  app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof WorkflowsUnreachableError) return void res.status(503).json({ error: err.message });
    console.error(err);
    res.status(500).json({ error: err.message });
  });

  return app;
}
