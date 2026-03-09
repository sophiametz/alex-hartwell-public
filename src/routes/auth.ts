import { Router, Request, Response } from "express";
import { google } from "googleapis";
import { config } from "../config";
import { prisma } from "../db/client";
import { watchInbox } from "../email/gmail";

const router = Router();

const SCOPES = [
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/gmail.send",
  "https://www.googleapis.com/auth/gmail.modify",
  "https://www.googleapis.com/auth/calendar.events",
];

function buildOAuth2Client() {
  return new google.auth.OAuth2(
    config.GMAIL_CLIENT_ID,
    config.GMAIL_CLIENT_SECRET,
    config.GMAIL_REDIRECT_URI
  );
}

/**
 * GET /auth/gmail?type=personal|professional|ea&sendingEmail=alex@startup.com
 *
 * type=personal        — reads + sends from self, writes in user's voice
 * type=professional    — reads from this account, sends via sendingEmail (Alex)
 * type=ea              — reads + sends from self, writes as Alex Hartwell
 *
 * The type and sendingEmail are encoded into the OAuth state param.
 */
router.get("/gmail", (req: Request, res: Response) => {
  const type = (req.query.type as string) || "personal";
  const sendingEmail = (req.query.sendingEmail as string) || "";
  const oauth2Client = buildOAuth2Client();

  const state = JSON.stringify({ type, sendingEmail });

  const url = oauth2Client.generateAuthUrl({
    access_type: "offline",
    scope: SCOPES,
    prompt: "consent",
    state,
  });

  res.redirect(url);
});

/**
 * GET /auth/gmail/callback
 *
 * Google redirects here with ?code=... after the user grants access.
 */
router.get("/gmail/callback", async (req: Request, res: Response) => {
  const { code, state, error } = req.query;

  if (error) {
    res.status(400).send(`OAuth error: ${error}`);
    return;
  }

  if (!code) {
    res.status(400).send("Missing code parameter");
    return;
  }

  try {
    const oauth2Client = buildOAuth2Client();
    const { tokens } = await oauth2Client.getToken(code as string);
    oauth2Client.setCredentials(tokens);

    const gmail = google.gmail({ version: "v1", auth: oauth2Client });
    const profile = await gmail.users.getProfile({ userId: "me" });
    const email = profile.data.emailAddress!;

    let accountType = "personal";
    let sendingEmail: string | null = null;

    try {
      const parsed = JSON.parse(state as string);
      accountType = parsed.type || "personal";
      sendingEmail = parsed.sendingEmail || null;
    } catch {
      accountType = (state as string) || "personal";
    }

    const account = await prisma.emailAccount.upsert({
      where: { email },
      update: {
        accessToken: tokens.access_token!,
        refreshToken: tokens.refresh_token ?? undefined,
        type: accountType,
        sendingEmail,
      },
      create: {
        email,
        type: accountType,
        accessToken: tokens.access_token!,
        refreshToken: tokens.refresh_token!,
        sendingEmail,
      },
    });

    // Register Pub/Sub push notifications
    const historyId = await watchInbox(gmail, config.GOOGLE_PUBSUB_TOPIC);
    await prisma.emailAccount.update({
      where: { id: account.id },
      data: { historyId },
    });

    res.status(200).send(
      `✅ Connected <strong>${email}</strong> as <strong>${accountType}</strong>. ` +
      (sendingEmail ? `Replies will send from <strong>${sendingEmail}</strong>. ` : "") +
      `Push notifications registered (historyId: ${historyId}).`
    );
  } catch (err) {
    console.error("[auth] OAuth callback error:", err);
    res.status(500).send(`Internal error: ${(err as Error).message}`);
  }
});

export default router;
