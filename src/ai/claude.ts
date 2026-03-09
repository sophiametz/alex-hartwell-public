import Anthropic from "@anthropic-ai/sdk";
import { config } from "../config";

const client = new Anthropic({ apiKey: config.ANTHROPIC_API_KEY });

export type Message = Anthropic.Messages.MessageParam;

const MODEL = "claude-sonnet-4-6";

function isOverloaded(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  return (err as { status?: number }).status === 529;
}

/** Call fn with exponential backoff on 529 overloaded errors. */
async function withRetry<T>(fn: () => Promise<T>, maxAttempts = 4): Promise<T> {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (isOverloaded(err) && attempt < maxAttempts) {
        const delay = 2000 * 2 ** (attempt - 1); // 2s, 4s, 8s
        console.warn(`[claude] API overloaded — retrying in ${delay}ms (attempt ${attempt}/${maxAttempts})`);
        await new Promise((r) => setTimeout(r, delay));
        continue;
      }
      throw err;
    }
  }
  throw new Error("Unreachable");
}

/** Send a single-turn message to Claude and return the text content. */
export async function ask(
  systemPrompt: string,
  userMessage: string
): Promise<string> {
  try {
    const message = await withRetry(() => client.messages.create({
      model: MODEL,
      max_tokens: 1024,
      system: systemPrompt,
      messages: [{ role: "user", content: userMessage }],
    }));

    const block = message.content[0];
    if (block.type !== "text") {
      throw new Error(`Unexpected content block type: ${block.type}`);
    }
    return block.text.trim();
  } catch (err: unknown) {
    if (isCreditError(err)) {
      // Lazy import to avoid circular dependency
      const { sendNotification } = await import("../telegram/client");
      await sendNotification(
        "⚠️ *Alex Hartwell* — Anthropic API credits are too low. Emails cannot be processed until credits are topped up.\n\nhttps://console.anthropic.com"
      ).catch(() => {}); // don't let notification failure mask the original error
    }
    throw err;
  }
}

function isCreditError(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const e = err as { status?: number; error?: { error?: { message?: string } } };
  return (
    e.status === 400 &&
    (e.error?.error?.message ?? "").toLowerCase().includes("credit balance")
  );
}

/**
 * Multi-turn chat — pass the full conversation history for context-aware replies.
 * Returns the assistant's response text.
 */
export async function chat(
  systemPrompt: string,
  messages: Message[]
): Promise<string> {
  try {
    const response = await withRetry(() => client.messages.create({
      model: MODEL,
      max_tokens: 1024,
      system: systemPrompt,
      messages,
    }));
    const block = response.content[0];
    if (block.type !== "text") throw new Error(`Unexpected block type: ${block.type}`);
    return block.text.trim();
  } catch (err: unknown) {
    if (isCreditError(err)) {
      const { sendNotification } = await import("../telegram/client");
      await sendNotification(
        "⚠️ Anthropic credits too low — top up at https://console.anthropic.com"
      ).catch(() => {});
    }
    throw err;
  }
}

/** Convenience wrapper: parse Claude's response as JSON, throwing on failure. */
export async function askJSON<T>(
  systemPrompt: string,
  userMessage: string
): Promise<T> {
  const raw = await ask(systemPrompt, userMessage);
  try {
    return JSON.parse(raw) as T;
  } catch {
    throw new Error(`Claude returned non-JSON response: ${raw}`);
  }
}

/**
 * Agentic tool-use loop. Calls Claude with the given tools, executes any tool
 * calls via `executeToolFn`, and loops until Claude produces a plain text
 * response (stop_reason === "end_turn") or maxIterations is reached.
 *
 * Tool results are NOT written to the caller's conversation history — only the
 * final text response should be stored by the caller.
 */
export async function chatWithTools(
  systemPrompt: string,
  messages: Message[],
  tools: Anthropic.Tool[],
  executeToolFn: (name: string, input: Record<string, unknown>) => Promise<string>,
  maxIterations = 6
): Promise<string> {
  let currentMessages: Anthropic.Messages.MessageParam[] = [...messages];

  for (let i = 0; i < maxIterations; i++) {
    let response: Anthropic.Messages.Message;
    try {
      response = await withRetry(() => client.messages.create({
        model: MODEL,
        max_tokens: 2048,
        system: systemPrompt,
        tools,
        messages: currentMessages,
      }));
    } catch (err: unknown) {
      if (isCreditError(err)) {
        const { sendNotification } = await import("../telegram/client");
        await sendNotification(
          "⚠️ Anthropic credits too low — top up at https://console.anthropic.com"
        ).catch(() => {});
      }
      throw err;
    }

    if (response.stop_reason === "end_turn") {
      const textBlock = response.content.find(
        (b): b is Anthropic.Messages.TextBlock => b.type === "text"
      );
      return textBlock?.text.trim() ?? "Done.";
    }

    if (response.stop_reason === "tool_use") {
      const toolUses = response.content.filter(
        (b): b is Anthropic.Messages.ToolUseBlock => b.type === "tool_use"
      );

      // Add the assistant turn (contains the tool call blocks)
      currentMessages = [...currentMessages, { role: "assistant", content: response.content }];

      // Execute tools sequentially — side effects must be ordered
      const results: Anthropic.Messages.ToolResultBlockParam[] = [];
      for (const toolUse of toolUses) {
        console.log(`[tools] → ${toolUse.name}`, JSON.stringify(toolUse.input));
        const result = await executeToolFn(
          toolUse.name,
          toolUse.input as Record<string, unknown>
        ).catch((err: unknown) => `Error: ${(err as Error).message}`);
        console.log(`[tools] ← ${toolUse.name}:`, result.slice(0, 120));
        results.push({ type: "tool_result", tool_use_id: toolUse.id, content: result });
      }

      currentMessages = [...currentMessages, { role: "user", content: results }];
      continue;
    }

    break; // unexpected stop_reason
  }

  return "Something went wrong — please try again.";
}
