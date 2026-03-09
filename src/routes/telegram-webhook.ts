import { Router, Request, Response } from "express";
import { handleInboundTelegram } from "../telegram/handler";

const router = Router();

/**
 * POST /webhooks/telegram
 *
 * Telegram sends updates here for every inbound message.
 */
router.post("/", async (req: Request, res: Response) => {
  // Acknowledge immediately
  res.sendStatus(200);

  try {
    const message = req.body?.message;
    if (!message) return;

    const chatId: number = message.chat?.id;
    const text: string = message.text ?? "";
    const replyToMessageId: number | undefined = message.reply_to_message?.message_id;

    if (!chatId || !text) return;

    await handleInboundTelegram(chatId, text, replyToMessageId);
  } catch (err) {
    console.error("[telegram-webhook] Error:", err);
  }
});

export default router;
