// The lesson agent: a model in a loop that chooses its own tools.
//
// Grading is a fixed pipeline (transcribe -> grade -> record). This is the other
// kind of AI work: the model gets three tools and a goal ("write a short lesson on
// what this learner keeps getting wrong"), decides which tools to call, in what
// order and how often, and says when it's done by answering in markdown instead
// of calling a tool. Every model turn and every tool call goes through `step`, so
// inside the buildLesson flow each one is a recorded Workflows step: a retry or a
// replay resumes where it stopped and doesn't pay again for finished turns.
import { getItem } from "@dimelo/corpus";
import type { LessonStep } from "@dimelo/db";
import type { WeakSpot } from "@dimelo/fold";

// ---- the conversation, provider-neutral ---------------------------------------

export type ToolCall = { name: string; args: Record<string, unknown> };
export type AgentMessage =
  | { role: "user"; text: string }
  /** raw: the provider's own reply, kept verbatim (Gemini 3 needs its thought signatures back). */
  | { role: "model"; text?: string; calls?: ToolCall[]; raw?: unknown }
  | { role: "tool"; results: { name: string; response: unknown }[] };

export type ModelReply = { text?: string; calls?: ToolCall[]; raw?: unknown };

export interface LessonModel {
  name: string;
  /** final: tools are off for this turn, so the model has to write the lesson. */
  next(input: { system: string; messages: AgentMessage[]; tools: ToolDecl[]; final: boolean }): Promise<ModelReply>;
}

export type SearchResult = { summary: string; sources: { title: string; url: string }[] };
export interface WebSearch {
  search(query: string): Promise<SearchResult>;
}

// ---- the tools ----------------------------------------------------------------

export type ToolDecl = { name: string; description: string; parameters: Record<string, unknown> };

export const TOOLS: ToolDecl[] = [
  {
    name: "getWeakSpots",
    description: "The learner's weak spots, folded from their ledger of graded answers: items they keep missing, with how often, the error tags, and what they said instead. Call this first.",
    parameters: { type: "object", properties: { limit: { type: "integer", description: "How many items, 1 to 8. Default 5." } } },
  },
  {
    name: "lookupCorpus",
    description: "Details for corpus items by id: for a word, its Spanish lemma, part of speech, gender and English meanings; for a grammar point, its plain-English rule and example sentences.",
    parameters: {
      type: "object",
      properties: { itemIds: { type: "array", items: { type: "string" }, description: "Up to 8 item ids from getWeakSpots." } },
      required: ["itemIds"],
    },
  },
  {
    name: "webSearch",
    description: "Search the web for one thing a lesson needs: a real-world example sentence, a memory trick, or a common-mistake explanation. Returns a short summary and source links. At most 2 searches per lesson.",
    parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
  },
];

export const LIMITS = { maxTurns: 6, maxSearches: 2, maxIds: 8, maxMarkdown: 8000 };

export const LESSON_SYSTEM = `You are a Spanish tutor for an English speaker. Write one short lesson on what this learner keeps getting wrong.

Work in steps with your tools:
1. Call getWeakSpots to see what they miss.
2. Call lookupCorpus for the items you'll teach (the 2 to 4 that matter most).
3. If it helps, call webSearch (at most twice) for a real example or a memory trick.
When you have enough, stop calling tools and reply with the lesson.

The lesson is markdown only (no HTML), under 450 words:
- a "# " title, then one "## " section per item: what went wrong in one plain sentence, the right Spanish, two example sentences with English, and one line to practice out loud.
- Plain English, no grammar jargon. Be warm and brief.
- If you used webSearch, end with "## Sources" and the links as markdown links.
- If there are no weak spots yet, write a short note saying so and suggesting a practice round.`;

export type ToolDeps = {
  /** The learner's weak spots. Bound to one user by the caller: the model can't ask for anyone else's. */
  weakSpots(limit: number): Promise<WeakSpot[]>;
  search: WebSearch;
};

/** Run one tool call. Bad arguments come back to the model as an error it can read, not a crash. */
export async function runTool(call: ToolCall, deps: ToolDeps, usage: { searches: number }): Promise<unknown> {
  switch (call.name) {
    case "getWeakSpots": {
      const limit = clampInt(call.args.limit, 1, LIMITS.maxIds, 5);
      const spots = await deps.weakSpots(limit);
      return { weakSpots: spots.map((s) => ({ ...s, ...describe(s.itemId) })) };
    }
    case "lookupCorpus": {
      const ids = Array.isArray(call.args.itemIds) ? call.args.itemIds.filter((x): x is string => typeof x === "string").slice(0, LIMITS.maxIds) : [];
      if (!ids.length) return { error: "itemIds must be a non-empty array of item ids." };
      return { items: ids.map(lookup) };
    }
    case "webSearch": {
      const query = typeof call.args.query === "string" ? call.args.query.trim().slice(0, 200) : "";
      if (!query) return { error: "query must be a non-empty string." };
      if (usage.searches >= LIMITS.maxSearches) return { error: `Search limit reached (${LIMITS.maxSearches}). Write the lesson with what you have.` };
      usage.searches++;
      try {
        return await deps.search.search(query);
      } catch (err) {
        // Search is optional: a failed search (quota, no grounding on this key) is
        // something the model can work around, not a reason to lose the lesson.
        return { error: `Web search failed: ${(err as Error).message.slice(0, 200)}. Write the lesson without it.` };
      }
    }
    default:
      return { error: `There's no tool called ${call.name}.` };
  }
}

function describe(itemId: string) {
  const item = getItem(itemId);
  if (!item) return { kind: "unknown" };
  return item.type === "vocab" ? { kind: "word", spanish: item.lemma, english: item.en[0] ?? "" } : { kind: "grammar", title: item.title };
}

function lookup(id: string) {
  const item = getItem(id);
  if (!item) return { itemId: id, error: "not in the corpus" };
  if (item.type === "vocab") return { itemId: id, kind: "word", spanish: item.lemma, partOfSpeech: item.pos, gender: item.gender ?? null, english: item.en.slice(0, 3), level: item.level };
  return { itemId: id, kind: "grammar", title: item.title, rule: item.rule, examples: item.examples.slice(0, 3), level: item.level };
}

function clampInt(v: unknown, lo: number, hi: number, fallback: number) {
  const n = typeof v === "number" ? Math.round(v) : Number.parseInt(String(v), 10);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fallback;
}

// ---- the loop -----------------------------------------------------------------

/** Runs fn(...args), recorded or not. In the flow it's ctx.step; in tests, a plain call. */
export type Step = <T>(name: string, fn: (...args: any[]) => Promise<T>, args: unknown[]) => Promise<T>;
const direct: Step = (_name, fn, args) => fn(...args);

export type LessonOutcome = { markdown: string; trace: LessonStep[]; model: string };

/**
 * The agent loop. Each turn the model either calls tools (we run them and hand back
 * the results) or answers with the lesson. It has LIMITS.maxTurns turns; on the last
 * one tools are switched off, so it always ends with a lesson.
 */
export async function runLessonAgent(model: LessonModel, deps: ToolDeps, opts: { step?: Step } = {}): Promise<LessonOutcome> {
  const step = opts.step ?? direct;
  const messages: AgentMessage[] = [{ role: "user", text: "Build my lesson." }];
  const trace: LessonStep[] = [];
  const usage = { searches: 0 };

  for (let turn = 1; turn <= LIMITS.maxTurns; turn++) {
    const final = turn === LIMITS.maxTurns;
    const reply = await step(`think-${turn}`, (msgs: AgentMessage[]) => model.next({ system: LESSON_SYSTEM, messages: msgs, tools: TOOLS, final }), [[...messages]]);
    const calls = final ? [] : (reply.calls ?? []);
    messages.push({ role: "model", text: reply.text, calls: reply.calls, raw: reply.raw });

    if (!calls.length) {
      const markdown = cleanMarkdown(reply.text ?? "");
      if (!markdown) throw new Error("The model finished without writing a lesson.");
      return { markdown, trace, model: model.name };
    }

    const results: { name: string; response: unknown }[] = [];
    for (const [i, call] of calls.entries()) {
      // usage rides along in the args so a replayed step sees the same search count.
      const out = await step(`tool-${turn}-${i + 1}-${call.name}`, async (c: ToolCall, u: { searches: number }) => {
        const counted = { ...u };
        const response = await runTool(c, deps, counted);
        return { response, searches: counted.searches };
      }, [call, usage]);
      usage.searches = out.searches;
      results.push({ name: call.name, response: out.response });
      trace.push({ turn, tool: call.name, args: call.args, summary: summarize(call.name, out.response) });
    }
    messages.push({ role: "tool", results });
  }
  throw new Error("unreachable: the last turn has tools switched off");
}

/** One line for the trace the lesson page shows: what the agent did and what it got. */
export function summarize(tool: string, response: unknown): string {
  const r = response as Record<string, any>;
  if (r?.error) return `error: ${r.error}`;
  if (tool === "getWeakSpots") return `${r.weakSpots?.length ?? 0} weak spots`;
  if (tool === "lookupCorpus") return `${r.items?.length ?? 0} items`;
  if (tool === "webSearch") return `${r.sources?.length ?? 0} sources`;
  return "done";
}

/** Markdown only: drop a wrapping code fence and any HTML tags, and cap the length. */
export function cleanMarkdown(text: string): string {
  let md = text.trim();
  const fence = md.match(/^```(?:markdown|md)?\n([\s\S]*?)\n```$/);
  if (fence) md = fence[1].trim();
  md = md.replace(/<\/?[a-z][^>]*>/gi, "");
  return md.slice(0, LIMITS.maxMarkdown);
}

// ---- keyless: a scripted agent ----------------------------------------------------

/**
 * The fake model for AI_PROVIDER=fake. It plays the same loop with a fixed plan
 * (weak spots -> look them up -> one search -> write), reading the real tool
 * results each turn, so a fresh fork shows a real trace and a lesson built from
 * the learner's own ledger.
 */
export function fakeLessonModel(): LessonModel {
  return {
    name: "fake@1",
    async next({ messages, final }) {
      const results = messages.filter((m): m is Extract<AgentMessage, { role: "tool" }> => m.role === "tool").flatMap((m) => m.results);
      const got = (name: string) => results.find((r) => r.name === name)?.response as Record<string, any> | undefined;
      const spots = (got("getWeakSpots")?.weakSpots ?? []) as (WeakSpot & { spanish?: string; english?: string; title?: string })[];
      if (!final) {
        if (!got("getWeakSpots")) return { calls: [{ name: "getWeakSpots", args: { limit: 5 } }] };
        if (spots.length && !got("lookupCorpus")) return { calls: [{ name: "lookupCorpus", args: { itemIds: spots.slice(0, 3).map((s) => s.itemId) } }] };
        if (spots.length && !got("webSearch")) {
          const first = spots[0];
          return { calls: [{ name: "webSearch", args: { query: `Spanish ${first.spanish ?? first.title ?? first.itemId} example sentence` } }] };
        }
      }
      return { text: fakeLesson(got("lookupCorpus")?.items ?? [], spots, got("webSearch") as SearchResult | undefined) };
    },
  };
}

function fakeLesson(items: Record<string, any>[], spots: WeakSpot[], search?: SearchResult): string {
  if (!spots.length) return "# Nothing to fix yet\n\nYou haven't missed anything that's still shaky. Do a practice round, and the next lesson will be about what trips you up.";
  const sections = items.filter((i) => !i.error).map((i) => {
    const spot = spots.find((s) => s.itemId === i.itemId);
    const said = spot?.recentMisses.find((m) => m.produced)?.produced;
    if (i.kind === "word") {
      const word = `${i.gender === "f" ? "la " : i.gender === "m" ? "el " : ""}${i.spanish}`;
      return `## ${word}: ${i.english[0] ?? ""}\n\n${said ? `You said *${said}*. ` : ""}You've missed this ${spot?.misses ?? 1} of ${spot?.attempts ?? 1} times. The word is **${word}**.\n\n- Say it three times, slowly: ${word}, ${word}, ${word}.\n\n**Out loud:** "${i.english[0] ?? ""}" in Spanish, without looking.`;
    }
    const ex = (i.examples as { es: string; en: string }[]).slice(0, 2).map((e) => `- ${e.es} (${e.en})`).join("\n");
    return `## ${i.title}\n\n${i.rule}\n\n${ex}\n\n**Out loud:** make one sentence of your own with it.`;
  });
  const sources = search?.sources.length ? `\n\n## Sources\n\n${search.sources.map((s) => `- [${s.title}](${s.url})`).join("\n")}` : "";
  return `# Your lesson: ${sections.length} things to fix\n\nWritten from your own answers. (Keyless mode: a scripted agent wrote this. Set AI_PROVIDER=gemini for a model-written lesson.)\n\n${sections.join("\n\n")}${sources}`;
}

/** Keyless search: no web, and says so. */
export const fakeSearch: WebSearch = {
  async search(query) {
    return { summary: `Keyless mode: no web search was run for "${query}".`, sources: [] };
  },
};
