import { Router, Request, Response } from "express";
import { handleGmailPush } from "../email/watcher";

const router = Router();

/**
 * POST /webhooks/gmail
 *
 * Receives Pub/Sub push notifications from Google.
 *
 * Pub/Sub wraps the payload like:
 * {
 *   "message": {
 *     "data": "<base64-encoded JSON>",
 *     "messageId": "...",
 *     "publishTime": "..."
 *   },
 *   "subscription": "projects/.../subscriptions/..."
 * }
 *
 * The decoded `data` field is:
 * { "emailAddress": "user@gmail.com", "historyId": "12345" }
 */
router.post("/", async (req: Request, res: Response) => {
  // Acknowledge immediately — Pub/Sub retries if it doesn't get a 2xx quickly
  res.sendStatus(204);

  try {
    const message = req.body?.message;
    if (!message?.data) {
      console.warn("[gmail-webhook] Missing message.data");
      return;
    }

    const decoded = Buffer.from(message.data, "base64").toString("utf-8");
    const payload = JSON.parse(decoded) as {
      emailAddress: string;
      historyId: string;
    };

    if (!payload.emailAddress || !payload.historyId) {
      console.warn("[gmail-webhook] Malformed payload:", payload);
      return;
    }

    await handleGmailPush(payload);
  } catch (err) {
    console.error("[gmail-webhook] Error handling push:", err);
  }
});

export default router;
