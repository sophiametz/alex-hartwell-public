import { google, gmail_v1 } from "googleapis";
import { OAuth2Client } from "google-auth-library";
import { config } from "../config";
import { prisma } from "../db/client";

/** Build an authenticated OAuth2 client for a given email account. */
export async function getOAuthClient(accountEmail: string): Promise<OAuth2Client> {
  const account = await prisma.emailAccount.findUniqueOrThrow({
    where: { email: accountEmail },
  });

  const oauth2Client = new google.auth.OAuth2(
    config.GMAIL_CLIENT_ID,
    config.GMAIL_CLIENT_SECRET,
    config.GMAIL_REDIRECT_URI
  );

  oauth2Client.setCredentials({
    access_token: account.accessToken,
    refresh_token: account.refreshToken,
  });

  // Automatically refresh and persist new tokens when they expire
  oauth2Client.on("tokens", async (tokens) => {
    if (tokens.access_token) {
      await prisma.emailAccount.update({
        where: { email: accountEmail },
        data: {
          accessToken: tokens.access_token,
          ...(tokens.refresh_token && { refreshToken: tokens.refresh_token }),
        },
      });
    }
  });

  return oauth2Client;
}

/** Return a Gmail API instance authenticated for the given account. */
export async function getGmailClient(accountEmail: string): Promise<gmail_v1.Gmail> {
  const auth = await getOAuthClient(accountEmail);
  return google.gmail({ version: "v1", auth });
}

export interface ParsedMessage {
  messageId: string;
  threadId: string;
  subject: string;
  from: string;
  to: string;
  bodyText: string;
  bodyHtml: string;
  date: string;
}

/** Fetch and decode a full Gmail message by ID. */
export async function fetchMessage(
  gmail: gmail_v1.Gmail,
  messageId: string
): Promise<ParsedMessage> {
  const res = await gmail.users.messages.get({
    userId: "me",
    id: messageId,
    format: "full",
  });

  const msg = res.data;
  const headers = msg.payload?.headers ?? [];

  const header = (name: string) =>
    headers.find((h) => h.name?.toLowerCase() === name.toLowerCase())?.value ?? "";

  const bodyText = extractBody(msg.payload, "text/plain");
  const bodyHtml = extractBody(msg.payload, "text/html");

  return {
    messageId: msg.id ?? messageId,
    threadId: msg.threadId ?? "",
    subject: header("subject"),
    from: header("from"),
    to: header("to"),
    bodyText,
    bodyHtml,
    date: header("date"),
  };
}

function extractBody(
  payload: gmail_v1.Schema$MessagePart | undefined,
  mimeType: string
): string {
  if (!payload) return "";

  if (payload.mimeType === mimeType && payload.body?.data) {
    return Buffer.from(payload.body.data, "base64").toString("utf-8");
  }

  for (const part of payload.parts ?? []) {
    const found = extractBody(part, mimeType);
    if (found) return found;
  }

  return "";
}

/** List new message IDs since a given historyId. */
export async function listNewMessageIds(
  gmail: gmail_v1.Gmail,
  startHistoryId: string
): Promise<string[]> {
  const messageIds: string[] = [];
  let pageToken: string | undefined;

  do {
    const res = await gmail.users.history.list({
      userId: "me",
      startHistoryId,
      historyTypes: ["messageAdded"],
      pageToken,
    });

    for (const record of res.data.history ?? []) {
      for (const added of record.messagesAdded ?? []) {
        if (added.message?.id) {
          messageIds.push(added.message.id);
        }
      }
    }

    pageToken = res.data.nextPageToken ?? undefined;
  } while (pageToken);

  // Deduplicate — a single message can appear in multiple history records
  return [...new Set(messageIds)];
}

/** Mark a message as read by removing the UNREAD label. */
export async function markAsRead(
  gmail: gmail_v1.Gmail,
  messageId: string
): Promise<void> {
  await gmail.users.messages.modify({
    userId: "me",
    id: messageId,
    requestBody: { removeLabelIds: ["UNREAD"] },
  });
}

/** Register Gmail Pub/Sub push notifications for an account. */
export async function watchInbox(
  gmail: gmail_v1.Gmail,
  topicName: string
): Promise<string> {
  const res = await gmail.users.watch({
    userId: "me",
    requestBody: {
      topicName,
      labelIds: ["INBOX"],
    },
  });
  return res.data.historyId ?? "";
}

/** Send an HTML email via Gmail API. Returns the sent message ID. */
export async function sendEmail(
  gmail: gmail_v1.Gmail,
  to: string,
  subject: string,
  replyBody: string,
  threadId?: string,
  originalBody?: string,
  inReplyToMessageId?: string,
  cc?: string
): Promise<string> {
  const fromRes = await gmail.users.getProfile({ userId: "me" });
  const fromEmail = fromRes.data.emailAddress ?? "";

  // Convert plain text reply to HTML paragraphs
  const replyHtml = replyBody
    .split(/\n\n+/)
    .map((p) => `<p>${p.replace(/\n/g, "<br>")}</p>`)
    .join("\n");

  // Build quoted original if available
  const quotedHtml = originalBody
    ? `<br><br><blockquote style="border-left:2px solid #ccc;padding-left:10px;color:#555;margin:0">
${originalBody.split(/\n/).map((l) => l || "&nbsp;").join("<br>")}
</blockquote>`
    : "";

  const htmlBody = `<div style="font-family:sans-serif;font-size:14px">${replyHtml}${quotedHtml}</div>`;

  // Build MIME message
  const boundary = `boundary_${Date.now()}`;
  const rawLines = [
    `From: ${fromEmail}`,
    `To: ${to}`,
    ...(cc ? [`Cc: ${cc}`] : []),
    `Subject: ${subject}`,
    ...(inReplyToMessageId
      ? [`In-Reply-To: ${inReplyToMessageId}`, `References: ${inReplyToMessageId}`]
      : []),
    "MIME-Version: 1.0",
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    "Content-Type: text/plain; charset=utf-8",
    "",
    replyBody,
    "",
    `--${boundary}`,
    "Content-Type: text/html; charset=utf-8",
    "",
    htmlBody,
    "",
    `--${boundary}--`,
  ].join("\r\n");

  const encoded = Buffer.from(rawLines)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

  const res = await gmail.users.messages.send({
    userId: "me",
    requestBody: { raw: encoded, ...(threadId && { threadId }) },
  });

  return res.data.id ?? "";
}
