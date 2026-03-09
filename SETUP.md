# Setup Guide

A step-by-step walkthrough to get Alex Hartwell running from scratch.

---

## What you'll need

Before you start, make sure you have accounts / access to:

| Service | What it's used for | Required? |
|---|---|---|
| **Gmail** (Google) | Reading and sending emails | ✅ Yes |
| **Telegram** | Receiving notifications and approving replies | ✅ Yes |
| **Anthropic** | Claude AI for drafting and classifying | ✅ Yes |
| **Railway** (or any Postgres host) | Database + hosting | ✅ Yes |
| **Google Cloud** | Gmail API + Pub/Sub push notifications | ✅ Yes |
| **Todoist** | Task management | ❌ Optional |
| **Dedicated EA email** | If you want replies sent "as Alex Hartwell" | ❌ Optional |

---

## Step 1 — Clone and install

```bash
git clone <your-fork-url> alex-hartwell
cd alex-hartwell
npm install
```

---

## Step 2 — Create your Telegram bot

1. Open Telegram and message **@BotFather**
2. Send `/newbot` and follow the prompts (pick any name and username)
3. BotFather gives you a **bot token** — save it as `TELEGRAM_BOT_TOKEN`
4. Start a conversation with your new bot (send it any message)
5. Visit `https://api.telegram.org/bot<YOUR_TOKEN>/getUpdates` in a browser
6. Find `"chat": {"id": ...}` in the response — that number is `TELEGRAM_CHAT_ID`

> The bot only responds to your chat ID. Anyone else who messages it is silently ignored.
> You must create your own bot — never share someone else's `TELEGRAM_BOT_TOKEN`.

---

## Step 3 — Set up Google Cloud

### 3a. Create a project and enable APIs

1. Go to [console.cloud.google.com](https://console.cloud.google.com)
2. Create a new project (e.g. "alex-hartwell")
3. Enable these APIs:
   - **Gmail API**
   - **Google Calendar API**
   - **Cloud Pub/Sub API**

### 3b. Create OAuth credentials

1. Go to **APIs & Services → Credentials**
2. Create **OAuth 2.0 Client ID** → type: **Web application**
3. Add your authorised redirect URI — this must match your deployed app URL:
   - Local testing: `http://localhost:3000/auth/gmail/callback`
   - Railway: `https://your-railway-app.up.railway.app/auth/gmail/callback`
4. Save `GMAIL_CLIENT_ID` and `GMAIL_CLIENT_SECRET`

### 3c. Create the Pub/Sub topic

```bash
gcloud pubsub topics create gmail-notifications --project=YOUR_PROJECT_ID
gcloud pubsub subscriptions create gmail-push \
  --topic=gmail-notifications \
  --push-endpoint=https://your-railway-app.up.railway.app/webhooks/gmail \
  --project=YOUR_PROJECT_ID
```

Save the full topic path as `GOOGLE_PUBSUB_TOPIC`:
```
projects/YOUR_PROJECT_ID/topics/gmail-notifications
```

Grant Gmail permission to publish to this topic:
```bash
gcloud pubsub topics add-iam-policy-binding gmail-notifications \
  --member="serviceAccount:gmail-api-push@system.gserviceaccount.com" \
  --role="roles/pubsub.publisher" \
  --project=YOUR_PROJECT_ID
```

---

## Step 4 — Set up the database

### Option A: Railway (recommended — free tier available)

1. Create a Railway project at [railway.app](https://railway.app)
2. Add a **PostgreSQL** service
3. Copy the `DATABASE_URL` from the service's connect tab

### Option B: Any Postgres

Use any Postgres URL in the format:
```
postgresql://user:password@host:5432/dbname
```

---

## Step 5 — Fill in .env

```bash
cp .env.example .env
```

Edit `.env` with all your credentials:

```env
USER_FULL_NAME=Your Full Name

DATABASE_URL=postgresql://...
ANTHROPIC_API_KEY=sk-ant-...

GMAIL_CLIENT_ID=...
GMAIL_CLIENT_SECRET=...
GMAIL_REDIRECT_URI=https://your-app.railway.app/auth/gmail/callback

GOOGLE_PUBSUB_TOPIC=projects/YOUR_PROJECT/topics/gmail-notifications

TELEGRAM_BOT_TOKEN=123456:ABCdef...
TELEGRAM_CHAT_ID=123456789

# Optional
TODOIST_API_TOKEN=...
WORK_CALENDAR_URL=https://outlook.live.com/owa/calendar/...ics
```

> `GMAIL_REDIRECT_URI` must exactly match what you registered in Google Cloud Console.

---

## Step 6 — Run database migrations

```bash
npx prisma migrate dev --name init
```

---

## Step 7 — Start the server

**For local testing**, start the server and expose it publicly using ngrok:

```bash
npm run dev
# in a second terminal:
npx ngrok http 3000
```

Note the ngrok HTTPS URL (e.g. `https://abc123.ngrok.io`). Use this as your base URL for the next step and update `GMAIL_REDIRECT_URI` and the Pub/Sub endpoint to match.

**For production**, deploy to Railway and use your Railway URL everywhere.

---

## Step 8 — Connect your Gmail accounts

The auth flow runs on the server, so you visit the URL wherever the server is running:

- **Local**: `http://localhost:3000/auth/gmail?type=personal`
- **Railway**: `https://your-app.railway.app/auth/gmail?type=personal`

Visit the appropriate URL in your browser. It redirects to Google OAuth, asks for permission, then saves the tokens to your database.

**Personal Gmail:**
```
/auth/gmail?type=personal
```

**Work Gmail (if you have a separate work account):**
```
/auth/gmail?type=professional
```

**With a dedicated EA email** (optional — see "EA Email" section below):
```
/auth/gmail?type=professional&sendingEmail=alex@yourdomain.com
```

---

## Step 9 — Test it

1. Send a test email to your connected Gmail address from another account
2. Watch the server logs — you should see it classified and a draft created
3. Check Telegram — Alex should send you an approval message
4. Reply "yes" to send, "no" to reject, or write edit instructions like "make it shorter"

---

## Deploying to Railway

1. Push your code to a GitHub repo
2. Connect it to Railway (**New Project → Deploy from GitHub**)
3. Add all env vars under **Variables** in Railway
4. Set the start command: `npm start`
5. Make sure `GMAIL_REDIRECT_URI` and the Pub/Sub push endpoint match your Railway URL

---

## Optional: Dedicated EA Email

By default, Alex sends replies from your own Gmail account, signed as Alex Hartwell. This is the simplest setup and the email appears in your Sent folder.

If you want replies to genuinely come **from a separate email address** (e.g. `alex@yourdomain.com`):

1. Create a Gmail account for Alex at that address
2. Connect it:
   ```
   /auth/gmail?type=ea
   ```
3. Re-connect your personal/professional account with `sendingEmail` set:
   ```
   /auth/gmail?type=professional&sendingEmail=alex@yourdomain.com
   ```

When an EA email is set up and authenticated, replies sent "as Alex" will come from that address and you'll be Cc'd. If the EA account isn't configured, the system falls back to your own Gmail automatically — so skipping this is totally fine.

---

## Optional: Todoist Integration

1. Go to Todoist → Settings → Integrations → Developer → copy your **API token**
2. Add to `.env`: `TODOIST_API_TOKEN=your_token`

Alex will then add tasks directly to your Todoist inbox when you ask, or when an email contains a clear offline action item.

---

## Optional: Work Calendar (Outlook / ICS)

If you have a work calendar in Outlook (or any calendar that exports an ICS feed), Alex can merge it with your Google Calendar when proposing meeting slots.

1. Find your calendar's ICS URL (in Outlook: Calendar → Share → Get a link → ICS format)
2. Add to `.env`: `WORK_CALENDAR_URL=https://...ics`

---

## Customising Calendar Availability

The default scheduling rules are hardcoded in `src/calendar/slots.ts`:

- **Working hours**: 08:30–18:00 UTC, Monday–Friday
- **Lunch**: 12:00–13:00 blocked
- **Coffee/calls**: morning first (09:00–11:00), then early afternoon (14:00–16:30)
- **Drinks**: evening slots from 18:00, minimum 15 min buffer after work
- **In-person buffer**: 45 min either side of coffee/drinks (so back-to-back meetings don't crowd them)
- **Call duration**: 30 min | **Coffee/drinks**: 60 min

To change these, edit the constants at the top of `src/calendar/slots.ts`:

```typescript
const WORK_START   = { h: 8,  m: 30 };  // change to suit your schedule
const WORK_END     = { h: 18, m: 0  };
const LUNCH_START  = { h: 12, m: 0 };
const LUNCH_END    = { h: 13, m: 0 };
const IN_PERSON_BUFFER_MIN = 45;        // reduce if you're ok with tighter scheduling

const DURATION: Record<MeetingType, number> = {
  coffee: 60,
  drink:  60,
  call:   30,
};
```

Slot preference order (which times are offered first) is in `candidateHoursMinutes()` in the same file.

---

## Troubleshooting

**Alex says it sent but I can't find the email**
- Check server logs for `[handler] Sending from ... to ...` — this shows which account and recipient
- If sending from an EA account, check *that* account's Sent folder (not your personal Gmail)
- If sent from your own account, check the Sent folder of the Gmail account that received the original email (you may have multiple accounts connected)

**Emails not triggering Alex**
- Check that the Pub/Sub subscription push endpoint matches your current app URL
- Verify Gmail watch is active: look for `watch renewal` in server logs on startup
- Confirm your Railway app is running and the URL is publicly reachable

**OAuth / redirect errors**
- `GMAIL_REDIRECT_URI` must exactly match what is registered in Google Cloud Console
- If testing locally, register `http://localhost:3000/auth/gmail/callback` in Google Cloud and set the same in `.env`
- Tokens can be refreshed by re-visiting `/auth/gmail?type=personal`

**No calendar slots proposed**
- Check logs for `[calendar] Failed to fetch Google Calendar for ...`
- The connected account needs Google Calendar API enabled and the OAuth scope `https://www.googleapis.com/auth/calendar.readonly`

**Todoist tasks not appearing**
- Verify `TODOIST_API_TOKEN` is set in Railway variables
- Check logs for `[tools] add_task:` to see if it succeeded or failed
