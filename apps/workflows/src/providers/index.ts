// Which AI provider grades answers. AI_PROVIDER=fake (the default) needs no keys.
// Real speech-to-text and model graders plug in here behind the same interfaces.
import { fakeProviders } from "./fake.js";
import type { Providers } from "./types.js";

export type { Check, Grade, Grader, Providers, Transcriber } from "./types.js";
export { fakeGrader, fakeProviders, fakeTranscriber } from "./fake.js";

export function providersFromEnv(env = process.env): Providers {
  const name = env.AI_PROVIDER ?? "fake";
  if (name === "fake") return fakeProviders();
  throw new Error(`AI_PROVIDER=${name} isn't supported yet. Use AI_PROVIDER=fake.`);
}
