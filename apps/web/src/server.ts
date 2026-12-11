import { fromNodeHeaders, toNodeHandler } from "better-auth/node";
import { createPool } from "@dimelo/db";
import { createApp } from "./app.js";
import { createAuth } from "./auth.js";
import { getFlowRun, MISSING_KEY, startFlow, startTask } from "./workflows.js";

if (process.env.RENDER_USE_LOCAL_DEV !== "true" && !process.env.RENDER_API_KEY) console.warn(MISSING_KEY);

const pool = createPool();
const auth = createAuth(pool);

const app = createApp({
  pool,
  authHandler: toNodeHandler(auth),
  getUser: async (req) => (await auth.api.getSession({ headers: fromNodeHeaders(req.headers) }))?.user ?? null,
  startTask,
  startFlow,
  getFlowRun,
});

const port = Number(process.env.PORT ?? 3000);
app.listen(port, () => console.log(`Dímelo web listening on http://localhost:${port}`));
