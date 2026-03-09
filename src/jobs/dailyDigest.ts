import cron from "node-cron";
import { prisma } from "../db/client";
import { ask } from "../ai/claude";
import { sendNotification } from "../telegram/client";

const DIGEST_PROMPT = `You are Alex Hartwell, an AI Executive Assistant. Write a single
short sentence summarising a list of emails that didn't require a reply — things like
newsletters, confirmations, FYI messages, and noise. The tone is conversational, like
briefing someone verbally. Start with "Today" or "This morning/afternoon". Don't list
every email mechanically — group similar ones, name senders naturally, keep it to one
flowing sentence. Maximum 40 words.

Example: "Today we had a delivery confirmation from Amazon, a newsletter from Stripe,
a reminder about Tuesday's event, and a note from your vet about their holiday closure."`;

export async function sendDailyDigest(): Promise<void> {
  const startOfDay = new Date();
  startOfDay.setUTCHours(0, 0, 0, 0);

  // Fetch all threads received today that Alex didn't flag for approval
  // (noise, or requiresReply=false — i.e. no actions created)
  const threads = await prisma.thread.findMany({
    where: {
      createdAt: { gte: startOfDay },
      OR: [
        { category: "noise" },
        { actions: { none: {} } },
      ],
    },
    select: {
      subject: true,
      from: true,
      summary: true,
      category: true,
    },
    orderBy: { createdAt: "asc" },
  });

  if (threads.length === 0) {
    await sendNotification("No unimportant emails today — everything that came in needed attention.");
    return;
  }

  const list = threads
    .map((t) => `- From: ${t.from} | Subject: ${t.subject} | Summary: ${t.summary ?? "no summary"}`)
    .join("\n");

  const digest = await ask(DIGEST_PROMPT, `Emails to summarise:\n${list}`);
  await sendNotification(`📬 ${digest}`);
}

/** Register the daily digest cron job — runs at 7PM GMT every day. */
export function registerDailyDigest(): void {
  // "0 19 * * *" = 19:00 UTC every day
  cron.schedule("0 19 * * *", async () => {
    console.log("[digest] Running daily digest...");
    try {
      await sendDailyDigest();
    } catch (err) {
      console.error("[digest] Failed to send daily digest:", err);
    }
  }, { timezone: "UTC" });

  console.log("📅  Daily digest scheduled for 19:00 UTC");
}
