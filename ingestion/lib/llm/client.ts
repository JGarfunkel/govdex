// Shared LLM helper for ingestion extraction passes (board members, body text,
// meeting schedule; body-topics should move onto this too). Forced single tool
// call per request, retries via the SDK, token accounting with a per-run cap.
//
// Model id comes from EXTRACT_MODEL, never hard-coded at call sites.
import Anthropic from "@anthropic-ai/sdk";

export const DEFAULT_EXTRACT_MODEL = "claude-haiku-5-5";

export function extractModel(): string {
  return process.env.EXTRACT_MODEL?.trim() || DEFAULT_EXTRACT_MODEL;
}

export interface ToolDef {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
}

export interface Usage {
  inputTokens: number;
  outputTokens: number;
}

// Per-process running total. A cap of 0/unset means unlimited. Checked before
// each call, so one call can overshoot by at most its own size.
const totals: Usage = { inputTokens: 0, outputTokens: 0 };

export function usageTotals(): Usage {
  return { ...totals };
}

function capTokens(): number {
  return Number(process.env.EXTRACT_MAX_TOKENS_PER_RUN ?? 0);
}

let client: Anthropic | undefined;
function getClient(): Anthropic {
  if (!client) {
    const apiKey = process.env.ANTHROPIC_API_KEY;
    if (!apiKey) throw new Error("ANTHROPIC_API_KEY is not set");
    client = new Anthropic({ apiKey, maxRetries: 4 });
  }
  return client;
}

export async function callTool<T>(opts: {
  model: string;
  system: string;
  user: string;
  tool: ToolDef;
  maxTokens?: number;
}): Promise<{ input: T; usage: Usage }> {
  const cap = capTokens();
  if (cap > 0 && totals.inputTokens + totals.outputTokens >= cap) {
    throw new Error(`EXTRACT_MAX_TOKENS_PER_RUN (${cap}) reached; stopping`);
  }
  const res = await getClient().messages.create({
    model: opts.model,
    max_tokens: opts.maxTokens ?? 4096,
    system: opts.system,
    messages: [{ role: "user", content: opts.user }],
    tools: [opts.tool as never],
    tool_choice: { type: "tool", name: opts.tool.name },
  });
  const usage = { inputTokens: res.usage.input_tokens, outputTokens: res.usage.output_tokens };
  totals.inputTokens += usage.inputTokens;
  totals.outputTokens += usage.outputTokens;
  const block = res.content.find((b) => b.type === "tool_use");
  if (!block || block.type !== "tool_use") {
    throw new Error(`model returned no tool call (stop_reason=${res.stop_reason})`);
  }
  if (res.stop_reason === "max_tokens") {
    throw new Error("model output truncated (max_tokens); tool input may be incomplete");
  }
  return { input: block.input as T, usage };
}
