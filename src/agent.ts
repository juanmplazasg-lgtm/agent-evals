import type Anthropic from "@anthropic-ai/sdk";
import { client, MODEL } from "./providers/index.js";
import { TOOLS, runTool } from "./tools.js";

export const SYSTEM = `You answer questions about a parts distributor's operation.

Rules:
- Every figure you state must come from a tool result. Never estimate, never infer a
  number from context, never carry a number over from an earlier example.
- If the tools cannot answer, say plainly that the data is not available and name what
  is missing. A refusal is a correct answer when the data is absent.
- Be brief. Operators are reading this between other tasks.`;

export type Trace = {
  answer: string;
  toolCalls: { name: string; input: Record<string, any>; result: unknown }[];
  stopReason: string | null;
};

/** Minimal tool-use loop. Kept small on purpose: the harness is the product, not this. */
export async function runAgent(question: string, maxTurns = 5): Promise<Trace> {
  const messages: Anthropic.MessageParam[] = [{ role: "user", content: question }];
  const toolCalls: Trace["toolCalls"] = [];
  let stopReason: string | null = null;

  for (let turn = 0; turn < maxTurns; turn++) {
    const res = await client.messages.create({
      model: MODEL,
      max_tokens: 1024,
      system: SYSTEM,
      tools: TOOLS,
      messages,
    });
    stopReason = res.stop_reason ?? null;

    const uses = res.content.filter((b): b is Anthropic.ToolUseBlock => b.type === "tool_use");
    if (!uses.length) {
      const text = res.content
        .filter((b): b is Anthropic.TextBlock => b.type === "text")
        .map((b) => b.text)
        .join("\n")
        .trim();
      return { answer: text, toolCalls, stopReason };
    }

    messages.push({ role: "assistant", content: res.content });
    const results: Anthropic.ToolResultBlockParam[] = [];
    for (const u of uses) {
      const input = (u.input ?? {}) as Record<string, any>;
      const result = runTool(u.name, input);
      toolCalls.push({ name: u.name, input, result });
      results.push({
        type: "tool_result",
        tool_use_id: u.id,
        content: JSON.stringify(result),
        is_error: !("ok" in result && result.ok),
      });
    }
    messages.push({ role: "user", content: results });
  }

  return { answer: "", toolCalls, stopReason: "max_turns" };
}
