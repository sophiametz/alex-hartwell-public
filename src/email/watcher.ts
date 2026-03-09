import { gmail_v1 } from "googleapis";
import { prisma } from "../db/client";
import { getGmailClient, fetchMessage, listNewMessageIds, markAsRead } from "./gmail";
import { processEmailWithAgent } from "./agent";
import { config } from "../config";

/**
 * Process a Gmail Pub/Sub push notification.
 *
 * The Pub/Sub message body (base64-decoded) looks like:
 *   { "emailAddress": "user@gmail.com", "historyId": "12345" }
 */
export async function handleGmailPush(payload: {
  emailAddress: string;
  historyId: string | number;
}): Promise<void> {
  const { emailAddress } = payload;
  const historyId = String(payload.historyId);

  const account = await prisma.emailAccount.findUnique({
    where: { email: emailAddress },
  });

  if (!account) {
    console.warn(`[watcher] No account found for ${emailAddress}`);
    return;
  }

  const previousHistoryId = account.historyId;

  // Update stored historyId immediately so we don't reprocess on next push
  await prisma.emailAccount.update({
    where: { id: account.id },
    data: { historyId },
  });

  if (!previousHistoryId) {
    console.log(`[watcher] Stored initial historyId for ${emailAddress}`);
    return;
  }

  const gmail = await getGmailClient(emailAddress);
  let messageIds: string[];

  try {
    messageIds = await listNewMessageIds(gmail, previousHistoryId);
  } catch (err) {
    // historyId expired (> 7 days) — reset and re-watch
    console.error(`[watcher] History expired for ${emailAddress}, re-watching`, err);
    await reWatch(gmail, account.id);
    return;
  }

  for (const messageId of messageIds) {
    await processMessage(
      gmail,
      messageId,
      account.id,
      account.email,
      account.type as "personal" | "professional"
    );
  }
}

async function processMessage(
  gmail: gmail_v1.Gmail,
  messageId: string,
  accountId: string,
  accountEmail: string,
  accountType: "personal" | "professional"
): Promise<void> {
  try {
    const msg = await fetchMessage(gmail, messageId);

    // Skip outbound emails (replies Alex sent from this account) — but NOT
    // self-emails where the user emailed themselves as a reminder (from == to == accountEmail).
    // Self-emails have accountEmail in both from AND to; outbound replies only have it in from.
    const isSelfEmail = msg.from.includes(accountEmail) && msg.to.includes(accountEmail);
    if (msg.from.includes(accountEmail) && !isSelfEmail) return;

    // Mark as read immediately — Alex has seen it
    await markAsRead(gmail, messageId).catch((err) =>
      console.warn(`[watcher] Could not mark message as read: ${err.message}`)
    );

    await processEmailWithAgent(msg, accountId, accountEmail, accountType);
  } catch (err) {
    console.error(`[watcher] Error processing message ${messageId}:`, err);
  }
}

async function reWatch(gmail: gmail_v1.Gmail, accountId: string): Promise<void> {
  const res = await gmail.users.watch({
    userId: "me",
    requestBody: { topicName: config.GOOGLE_PUBSUB_TOPIC, labelIds: ["INBOX"] },
  });
  await prisma.emailAccount.update({
    where: { id: accountId },
    data: { historyId: res.data.historyId ?? null },
  });
}
