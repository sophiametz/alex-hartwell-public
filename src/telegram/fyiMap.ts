/**
 * Maps Telegram message IDs of FYI notifications to the original email thread
 * they described. Allows the user to reply to a FYI with follow-up instructions
 * ("draft a reply", "offer Sunday anyway") and have Alex know which email to act on.
 */

export interface FyiContext {
  from: string;
  subject: string;
  threadId: string;      // DB thread ID
  originalBody: string;  // snippet of original email body
}

const map = new Map<number, FyiContext>();

export function registerFyi(telegramMessageId: number, ctx: FyiContext): void {
  map.set(telegramMessageId, ctx);
  // Keep last 100 entries
  if (map.size > 100) {
    const firstKey = map.keys().next().value;
    if (firstKey !== undefined) map.delete(firstKey);
  }
}

export function lookupFyi(telegramMessageId: number): FyiContext | undefined {
  return map.get(telegramMessageId);
}
