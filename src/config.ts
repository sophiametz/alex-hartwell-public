import { z } from "zod";

const schema = z.object({
  DATABASE_URL: z.string().url(),
  USER_FULL_NAME: z.string().default("the Principal"),
  ANTHROPIC_API_KEY: z.string().min(1),

  GMAIL_CLIENT_ID: z.string().min(1),
  GMAIL_CLIENT_SECRET: z.string().min(1),
  GMAIL_REDIRECT_URI: z.string().url(),

  TELEGRAM_BOT_TOKEN: z.string().min(1),
  TELEGRAM_CHAT_ID: z.coerce.number(),

  GOOGLE_PUBSUB_TOPIC: z.string().min(1),

  WORK_CALENDAR_URL: z.string().url().optional(),
  TODOIST_API_TOKEN: z.string().optional(),
  GMAIL_WEBHOOK_SECRET: z.string().optional(),
  PORT: z.coerce.number().default(3000),
  NODE_ENV: z.preprocess(
    (val) => (val === "" || val == null ? "production" : val),
    z.enum(["development", "production", "test"])
  ),
});

const parsed = schema.safeParse(process.env);

if (!parsed.success) {
  console.error("❌  Invalid environment variables:");
  for (const issue of parsed.error.issues) {
    console.error(`  ${issue.path.join(".")}: ${issue.message}`);
  }
  process.exit(1);
}

export const config = parsed.data;
