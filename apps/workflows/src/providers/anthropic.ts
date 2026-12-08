// Claude as the text grader, through the official SDK. Claude has no audio input,
// so it pairs with a transcriber from another provider. Structured output via
// output_config.format guarantees the reply matches the grade schema.
import type Anthropic from "@anthropic-ai/sdk";
import { GRADE_INSTRUCTIONS, gradeRequest, gradeSchema, GraderOutputError, parseGrade } from "./prompt.js";
import type { Limits, SpendGuard } from "./spend.js";
import type { Grader } from "./types.js";

export type AnthropicConfig = {
  apiKey: string;
  model: string;
  guard: SpendGuard;
  limits: Limits;
  /** Tests pass a stand-in client; otherwise the SDK is loaded on first use. */
  client?: Pick<Anthropic, "messages">;
};

export function anthropicGrader(cfg: AnthropicConfig): Grader {
  let client = cfg.client;
  return {
    name: `anthropic:${cfg.model}`,
    async grade({ transcript, card }) {
      await cfg.guard.check();
      if (!client) {
        const { default: AnthropicClient } = await import("@anthropic-ai/sdk");
        client = new AnthropicClient({ apiKey: cfg.apiKey });
      }
      const res = await client.messages.create({
        model: cfg.model,
        max_tokens: cfg.limits.maxOutputTokens,
        system: GRADE_INSTRUCTIONS,
        messages: [{ role: "user", content: gradeRequest(card, transcript) }],
        // Grading one short answer needs little thought; low effort keeps it cheap and quick.
        output_config: { effort: "low", format: { type: "json_schema", schema: gradeSchema(card) } },
      });
      await cfg.guard.record({ purpose: "grade", provider: "anthropic", model: cfg.model, inputTokens: res.usage.input_tokens, outputTokens: res.usage.output_tokens });
      if (res.stop_reason === "refusal") throw new GraderOutputError("Claude declined to grade this answer.");
      if (res.stop_reason === "max_tokens") throw new GraderOutputError(`Claude hit the ${cfg.limits.maxOutputTokens}-token cap (AI_MAX_OUTPUT_TOKENS).`);
      const text = res.content.map((b) => (b.type === "text" ? b.text : "")).join("");
      const { transcript: _ignored, ...grade } = parseGrade(text, card);
      return grade;
    },
  };
}
