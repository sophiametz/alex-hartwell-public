/**
 * Renews Gmail Pub/Sub watches every 6 days (watches expire after 7 days).
 * Without this, push notifications silently stop arriving for any account
 * whose watch has expired.
 */

import cron from "node-cron";
import { prisma } from "../db/client";
import { getGmailClient, watchInbox } from "../email/gmail";
import { config } from "../config";

export async function renewGmailWatches(): Promise<void> {
  const accounts = await prisma.emailAccount.findMany();

  for (const account of accounts) {
    try {
      const gmail = await getGmailClient(account.email);
      const historyId = await watchInbox(gmail, config.GOOGLE_PUBSUB_TOPIC);
      await prisma.emailAccount.update({
        where: { id: account.id },
        data: { historyId },
      });
      console.log(`[watch-renewal] Renewed watch for ${account.email} (historyId: ${historyId})`);
    } catch (err) {
      console.error(`[watch-renewal] Failed to renew watch for ${account.email}:`, (err as Error).message);
    }
  }
}

/** Register the watch renewal cron — runs every 6 days at 03:00 UTC. */
export function registerWatchRenewal(): void {
  // Every 6 days at 03:00 UTC
  cron.schedule("0 3 */6 * *", async () => {
    console.log("[watch-renewal] Renewing Gmail watches...");
    try {
      await renewGmailWatches();
    } catch (err) {
      console.error("[watch-renewal] Error:", err);
    }
  }, { timezone: "UTC" });

  // Also renew immediately on startup so any expired watches are fixed right away
  renewGmailWatches().catch((err) =>
    console.error("[watch-renewal] Startup renewal failed:", err)
  );

  console.log("📡  Gmail watch renewal scheduled (every 6 days + on startup)");
}
