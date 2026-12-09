// The card writer: card specs in, cards out. Any model writes the same way: the
// instructions and schema below, then parseCards checks every card with
// validateCard, so a card the model gets wrong is dropped (and replaced by a
// plain word card) instead of reaching the learner or the ledger.
import { getItem, normalizeAnswer, skillFor, templateCard, validateCard, type SpecLike, type WrittenCard } from "@dimelo/corpus";
import { GraderOutputError } from "./prompt.js";

/** One card to write. position keys the reply back to its spec. */
export type WriteSpec = SpecLike & { position: number };

export interface CardWriter {
  name: string;
  /** One result per spec, in order: a valid card, or null when this writer couldn't make one. */
  write(specs: WriteSpec[], opts?: { learnerLevel?: string }): Promise<(WrittenCard | null)[]>;
}

/** Specs per model call: keeps each reply well under AI_MAX_OUTPUT_TOKENS. */
export const WRITE_BATCH = 6;

/** The keyless writer: templates from @dimelo/corpus. */
export function fakeCardWriter(): CardWriter {
  return {
    name: "fake@1",
    async write(specs) {
      return specs.map((s) => {
        const card = templateCard(s, s.position);
        return card && !validateCard(card.length === s.length ? s : { ...s, targets: s.targets.slice(0, 1) }, card) ? card : null;
      });
    },
  };
}

export const WRITE_INSTRUCTIONS = `You write practice cards for a Spanish-learning app. The learner is an English speaker.
Each spec says which items the card must test, the direction, and the length.

- direction "en-es": the prompt is natural English; the answer is the natural Spanish a native speaker would say. The learner must produce the Spanish.
- direction "es-en": the prompt is natural Spanish; the answer is a natural English translation. The learner must show they understood.
- length "word": just the item. "phrase": 2 to 5 words around it. "sentence": one short, everyday sentence (at most 12 words).
- Use every target item, in the form its grammar point (if any) calls for. A verb drill spec (a verb and a tense or mood, length "phrase") is a subject plus the verb in that tense, like "she spoke" -> "habló" or "we were eating" -> "comíamos".
- Keep everything else simple and frequent, at or below the learner's level. Vary subjects and situations across cards. No names of real people, nothing unsafe or sad.
- items: one entry per target, with itemId exactly as given and "form": the exact words in the answer that show this item, copied from the answer. For "en-es" that is the Spanish form ("comí"); for "es-en" it is the English words that translate it ("ate"). A grammar point's form is the words that carry it (the verb form, the agreeing adjective).
- Return one card per spec, with its position.`;

/** What the model is told about each spec. */
export function writeRequest(specs: WriteSpec[], learnerLevel = "A2"): string {
  return JSON.stringify({
    learnerLevel,
    specs: specs.map((s) => ({
      position: s.position, direction: s.direction, length: s.length,
      targets: s.targets.map((id) => {
        const it = getItem(id);
        if (it?.type === "vocab") return { itemId: id, word: it.lemma, partOfSpeech: it.pos, gender: it.gender ?? null, meaning: it.en.slice(0, 3) };
        if (it?.type === "gram") return { itemId: id, grammar: it.title, rule: it.rule, example: it.examples[0] ?? null };
        return { itemId: id };
      }),
    })),
  }, null, 2);
}

export function writeSchema(specs: WriteSpec[]) {
  const ids = [...new Set(specs.flatMap((s) => s.targets))];
  return {
    type: "object", additionalProperties: false, required: ["cards"],
    properties: {
      cards: {
        type: "array",
        items: {
          type: "object", additionalProperties: false, required: ["position", "prompt", "answer", "items"],
          properties: {
            position: { type: "integer" },
            prompt: { type: "string" },
            answer: { type: "string" },
            items: {
              type: "array",
              items: {
                type: "object", additionalProperties: false, required: ["itemId", "form"],
                properties: { itemId: { type: "string", enum: ids }, form: { type: "string" } },
              },
            },
          },
        },
      },
    },
  };
}

/** The model's reply as cards, one per spec (null where it's missing or fails validateCard). */
export function parseCards(raw: string, specs: WriteSpec[]): (WrittenCard | null)[] {
  let data: { cards?: { position?: unknown; prompt?: unknown; answer?: unknown; items?: { itemId?: unknown; form?: unknown }[] }[] };
  try {
    data = JSON.parse(raw.trim().replace(/^```(?:json)?\s*|\s*```$/g, ""));
  } catch {
    throw new GraderOutputError("The card writer's reply isn't JSON.");
  }
  if (!Array.isArray(data?.cards)) throw new GraderOutputError("The card writer's reply has no cards.");
  return specs.map((spec) => {
    const c = data.cards!.find((x) => x?.position === spec.position);
    if (!c || typeof c.prompt !== "string" || typeof c.answer !== "string" || !Array.isArray(c.items)) return null;
    const items = c.items.flatMap((i) => {
      const item = typeof i?.itemId === "string" ? getItem(i.itemId) : undefined;
      if (!item || typeof i.form !== "string" || !spec.targets.includes(item.id)) return [];
      return [{ itemId: item.id, skill: skillFor(item, spec.direction), expect: normalizeAnswer(i.form) }];
    });
    const card: WrittenCard = { direction: spec.direction, length: spec.length, prompt: c.prompt.trim(), reference: c.answer.trim(), items };
    return validateCard(spec, card) ? null : card;
  });
}

/** Run a writer in WRITE_BATCH-sized calls. A failed call leaves its specs null. */
export async function writeInBatches(
  specs: WriteSpec[],
  call: (batch: WriteSpec[]) => Promise<(WrittenCard | null)[]>,
): Promise<(WrittenCard | null)[]> {
  const out: (WrittenCard | null)[] = [];
  for (let i = 0; i < specs.length; i += WRITE_BATCH) {
    const batch = specs.slice(i, i + WRITE_BATCH);
    try {
      out.push(...(await call(batch)));
    } catch (err) {
      console.warn(`card writer: batch at ${i} failed: ${(err as Error).message}`);
      out.push(...batch.map(() => null));
    }
  }
  return out;
}
