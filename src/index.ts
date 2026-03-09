// Load and validate env vars before anything else
import "./config";
import { config } from "./config";

import express from "express";
import { prisma } from "./db/client";
import { setWebhook } from "./telegram/client";
import { registerDailyDigest } from "./jobs/dailyDigest";
import { registerWatchRenewal } from "./jobs/watchRenewal";

import authRouter from "./routes/auth";
import gmailWebhookRouter from "./routes/gmail-webhook";
import telegramWebhookRouter from "./routes/telegram-webhook";

const app = express();

app.use(express.json());
app.use(express.urlencoded({ extended: false }));

// ─── Routes ────────────────────────────────────────────────────────────────

app.get("/health", (_req, res) => {
  res.json({ status: "ok", timestamp: new Date().toISOString() });
});

app.use("/auth", authRouter);
app.use("/webhooks/gmail", gmailWebhookRouter);
app.use("/webhooks/telegram", telegramWebhookRouter);

// ─── Start ─────────────────────────────────────────────────────────────────

async function start() {
  try {
    await prisma.$connect();
    console.log("✅  Database connected");
  } catch (err) {
    console.error("❌  Database connection failed:", err);
    process.exit(1);
  }

  app.listen(config.PORT, async () => {
    console.log(`🚀  Alex Hartwell running on port ${config.PORT}`);

    // Register scheduled jobs
    registerDailyDigest();
    registerWatchRenewal();

    // Register Telegram webhook
    if (config.NODE_ENV === "production" && process.env.BASE_URL) {
      const webhookUrl = `${process.env.BASE_URL}/webhooks/telegram`;
      await setWebhook(webhookUrl).catch(console.error);
    }
  });

  process.on("SIGTERM", async () => {
    console.log("SIGTERM received, shutting down…");
    await prisma.$disconnect();
    process.exit(0);
  });
}

start();
