/**
 * In-memory conversation history for the Telegram chat.
 * Keeps a rolling window of the last MAX_TURNS exchanges so Claude
 * has context for follow-up questions.
 *
 * Survives as long as the process is running. On restart (e.g. redeploy)
 * the history clears — this is acceptable for a personal assistant.
 */

import Anthropic from "@anthropic-ai/sdk";

type Message = Anthropic.Messages.MessageParam;

const MAX_MESSAGES = 40; // ~20 back-and-forth exchanges

const history: Message[] = [];

export function addUserMessage(text: string): void {
  history.push({ role: "user", content: text });
  trim();
}

export function addAssistantMessage(text: string): void {
  history.push({ role: "assistant", content: text });
  trim();
}

export function getHistory(): Message[] {
  return [...history];
}

export function clearHistory(): void {
  history.length = 0;
}

function trim(): void {
  while (history.length > MAX_MESSAGES) {
    history.shift();
  }
}
