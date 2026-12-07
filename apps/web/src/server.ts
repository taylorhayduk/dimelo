import express, { type NextFunction, type Request, type Response } from "express";
import { fromNodeHeaders, toNodeHandler } from "better-auth/node";
import { createPool, listVocabFacts, resetVocabFacts } from "@dimelo/db";
import { createAuth } from "./auth.js";
import { startTask, WorkflowsUnreachableError } from "./workflows.js";

const pool = createPool();
const auth = createAuth(pool);
const app = express();

// Better Auth must be mounted before express.json(): it reads the raw body itself.
app.all("/api/auth/*splat", toNodeHandler(auth));
app.use(express.json());
app.use(express.static(new URL("../public/", import.meta.url).pathname));

app.get("/healthz", async (_req, res) => {
  await pool.query("SELECT 1");
  res.json({ ok: true });
});

type Authed = Request & { userId: string };
async function requireUser(req: Request, res: Response, next: NextFunction) {
  const session = await auth.api.getSession({ headers: fromNodeHeaders(req.headers) });
  if (!session) return void res.status(401).json({ error: "Sign in first." });
  (req as Authed).userId = session.user.id;
  next();
}

app.get("/api/me", requireUser, async (req, res) => {
  const session = await auth.api.getSession({ headers: fromNodeHeaders(req.headers) });
  res.json(session?.user);
});

app.get("/api/vocab", async (_req, res) => {
  const { rows } = await pool.query(
    "SELECT id, spanish, english, pos, priority, prerequisite_ids FROM vocab_items ORDER BY priority DESC, id",
  );
  res.json(rows);
});

// Record a correct/incorrect use of a word. The web service doesn't write the ledger
// itself: it hands the fact to a workflow run and returns 202 right away.
app.post("/api/facts", requireUser, async (req, res) => {
  const { vocabItemId, correct, answer, prompt } = req.body ?? {};
  if (typeof vocabItemId !== "string" || typeof correct !== "boolean") {
    return void res.status(400).json({ error: "Body needs vocabItemId (string) and correct (boolean)." });
  }
  const run = await startTask("recordVocabFact", [
    { userId: (req as Authed).userId, vocabItemId, correct, source: "typed", answer, prompt },
  ]);
  res.status(202).json({ taskRunId: run.taskRunId });
});

app.get("/api/facts", requireUser, async (req, res) => {
  res.json(await listVocabFacts(pool, (req as Authed).userId));
});

app.post("/api/ledger/reset", requireUser, async (req, res) => {
  res.json({ deleted: await resetVocabFacts(pool, (req as Authed).userId) });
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

const port = Number(process.env.PORT ?? 3000);
app.listen(port, () => console.log(`Dímelo web listening on http://localhost:${port}`));
