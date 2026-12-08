import express, { type NextFunction, type Request, type RequestHandler, type Response } from "express";
import type pg from "pg";
import { listVocabFacts, resetVocabFacts } from "@dimelo/db";
import { corpusVersion, isVocabItemId, vocab } from "@dimelo/corpus";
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
  app.use(express.static(new URL("../public/", import.meta.url).pathname));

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
  app.get("/api/vocab", (_req, res) => {
    res.json({ version: corpusVersion, items: vocab });
  });

  // Record a correct/incorrect use of a word. The web service doesn't write the ledger
  // itself: it hands the fact to a workflow run and returns 202 right away.
  app.post("/api/facts", requireUser, async (req, res) => {
    const { vocabItemId, correct, answer, prompt } = req.body ?? {};
    if (typeof vocabItemId !== "string" || typeof correct !== "boolean") {
      return void res.status(400).json({ error: "Body needs vocabItemId (string) and correct (boolean)." });
    }
    if (!isVocabItemId(vocabItemId)) {
      return void res.status(400).json({ error: `Unknown vocab item id: ${vocabItemId}` });
    }
    const run = await startTask("recordVocabFact", [
      { userId: (req as Authed).user.id, vocabItemId, correct, source: "typed", answer, prompt },
    ]);
    res.status(202).json({ taskRunId: run.taskRunId });
  });

  app.get("/api/facts", requireUser, async (req, res) => {
    res.json(await listVocabFacts(pool, (req as Authed).user.id));
  });

  app.post("/api/ledger/reset", requireUser, async (req, res) => {
    res.json({ deleted: await resetVocabFacts(pool, (req as Authed).user.id) });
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
