import { config } from "../config";

const BASE_URL = `https://api.telegram.org/bot${config.TELEGRAM_BOT_TOKEN}`;

async function callTelegram(method: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const res = await fetch(`${BASE_URL}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json() as { ok: boolean; description?: string; result?: Record<string, unknown> };
  if (!data.ok) throw new Error(`Telegram API error: ${data.description}`);
  return data.result ?? {};
}

export interface ApprovalRequestParams {
  actionId: string;
  from: string;       // inbound: sender; compose: recipient
  subject: string;
  summary: string;
  priority: "high" | "normal" | "low";
  draft: string;
  compose?: boolean;  // true for outbound compose actions
  sendAs?: "alex" | "self"; // who will send the reply
  accountEmail?: string;    // the user's account email (shown when sendAs === "self")
}

const PRIORITY_EMOJI: Record<string, string> = {
  high: "🔴",
  normal: "🟡",
  low: "⚪",
};

/** Send an approval request to the user via Telegram. Returns the Telegram message_id. */
export async function sendApprovalRequest(params: ApprovalRequestParams): Promise<number> {
  const { actionId, from, subject, summary, priority, draft, compose, sendAs, accountEmail } = params;
  const emoji = PRIORITY_EMOJI[priority] ?? "🟡";

  const senderLabel = compose
    ? null
    : sendAs === "self" && accountEmail
      ? `*Sending as:* ${escapeMarkdown(accountEmail)} \\(directly\\)`
      : `*Sending as:* Alex Hartwell`;

  const infoText = [
    compose
      ? `✉️ *New outbound email* — ${emoji} ${priority.toUpperCase()}`
      : `📧 *New email* — ${emoji} ${priority.toUpperCase()}`,
    compose
      ? `*To:* ${escapeMarkdown(from)}`
      : `*From:* ${escapeMarkdown(from)}`,
    `*Subject:* ${escapeMarkdown(subject)}`,
    `*Summary:* ${escapeMarkdown(summary)}`,
    ...(senderLabel ? [senderLabel] : []),
    ``,
    compose ? `*Draft:*` : `*Draft reply:*`,
    escapeMarkdown(draft),
    ``,
    `*Action ID:* \`${actionId}\``,
  ].join("\n");

  const instructionsText = [
    `*How to respond:*`,
    `• Type *yes* to send the draft as\\-is`,
    `• Type *no* to discard it`,
    `• Type *rewrite* to generate a completely new draft`,
    `• Type *edit* followed by your instruction — e\\.g\\. _edit make it shorter_ or _edit more formal_`,
  ].join("\n");

  const result = await callTelegram("sendMessage", {
    chat_id: config.TELEGRAM_CHAT_ID,
    text: infoText,
    parse_mode: "MarkdownV2",
  });
  return (result.message_id as number) ?? 0;
}

export interface MeetingTypeRequestParams {
  actionId: string;
  from: string;
  subject: string;
  summary: string;
  priority: "high" | "normal" | "low";
}

/** Ask the user what type of meeting they want (coffee / drink / call). Returns message_id. */
export async function sendMeetingTypeRequest(params: MeetingTypeRequestParams): Promise<number> {
  const { from, subject, summary, priority } = params;
  const emoji = PRIORITY_EMOJI[priority] ?? "🟡";

  const text = [
    `📅 *Meeting request* — ${emoji} ${priority.toUpperCase()}`,
    `*From:* ${escapeMarkdown(from)}`,
    `*Subject:* ${escapeMarkdown(subject)}`,
    `*Summary:* ${escapeMarkdown(summary)}`,
    ``,
    `coffee / drink / call?`,
  ].join("\n");

  const result = await callTelegram("sendMessage", {
    chat_id: config.TELEGRAM_CHAT_ID,
    text,
    parse_mode: "MarkdownV2",
  });
  return (result.message_id as number) ?? 0;
}

/** Send a plain notification to the user. Returns the Telegram message_id. */
export async function sendNotification(text: string): Promise<number> {
  const result = await callTelegram("sendMessage", {
    chat_id: config.TELEGRAM_CHAT_ID,
    text,
  });
  return (result.message_id as number) ?? 0;
}

/** Set the webhook URL for incoming Telegram messages. */
export async function setWebhook(url: string): Promise<void> {
  await callTelegram("setWebhook", { url });
  console.log(`[telegram] Webhook set to ${url}`);
}

export function escapeMarkdown(text: string): string {
  return text.replace(/[_*[\]()~`>#+\-=|{}.!\\]/g, "\\$&");
}
