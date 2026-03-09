# Alex Hartwell — AI Executive Assistant

Alex Hartwell is a self-hosted AI executive assistant that monitors your Gmail, drafts replies in your voice, and sends them only after you approve via Telegram. It runs as a Node.js server and is designed to deploy on Railway (or any Node-compatible host).

## What it does

- **Reads incoming email** across one or more Gmail accounts via Pub/Sub push
- **Classifies and drafts replies** using Claude — either as you personally, or as "Alex Hartwell, Executive Assistant" depending on context
- **Sends a Telegram message** with the draft for your approval before anything is sent
- **Handles approvals, edits, and rejections** entirely through Telegram chat
- **Schedules meetings** by fetching your Google Calendar availability and including real free slots in draft replies
- **Answers inbox questions** via natural language ("did I reply to James last week?", "what did Sarah say about the contract?")
- **Creates calendar events** when meetings are confirmed
- **Adds tasks to Todoist** for offline actions extracted from emails

## Core loop

```
Email arrives (Gmail Pub/Sub)
  → Claude classifies & drafts reply
  → Telegram approval message sent to you
  → You reply: yes / edit / no
  → Email sent (or discarded)
```

## Stack

- **Runtime**: Node.js + TypeScript
- **Framework**: Express
- **Database**: PostgreSQL via Prisma
- **AI**: Anthropic Claude API (claude-sonnet / claude-haiku)
- **Email**: Gmail API (OAuth2) + Google Cloud Pub/Sub
- **Notifications**: Telegram Bot API
- **Calendar**: Google Calendar API + optional ICS feed
- **Tasks**: Todoist REST API (optional)
- **Deploy**: Railway (recommended)

## Prerequisites

Before you start, you will need:

- **Google Cloud project** with Gmail API and Cloud Pub/Sub enabled, and an OAuth2 client set up
- **Telegram bot** created via [@BotFather](https://t.me/BotFather) — get the bot token and your personal chat ID
- **PostgreSQL database** — Railway provides one with one click, or use any managed Postgres
- **Anthropic API key** from [console.anthropic.com](https://console.anthropic.com)
- Node.js 20+ installed locally

## Setup

See **[SETUP.md](./SETUP.md)** for the full step-by-step guide, including:
- Creating your Telegram bot (you need your own — never share someone else's bot token)
- Setting up Google Cloud, Gmail OAuth, and Pub/Sub
- Connecting multiple Gmail accounts
- Optional: dedicated EA email, Todoist, work Outlook calendar
- Customising calendar availability rules

**Quick start:**

```bash
git clone https://github.com/your-username/alex-hartwell.git
cd alex-hartwell
npm install
cp .env.example .env   # fill in your credentials
npx prisma migrate dev
npm run dev
```

Then visit `http://localhost:3000/auth/gmail?type=personal` **in your browser** (or your deployed app URL) to connect your Gmail account via OAuth.

## Environment variables

See `.env.example` for the full list. Key variables:

| Variable | Description |
|---|---|
| `USER_FULL_NAME` | Your full name — personalises the assistant to you |
| `DATABASE_URL` | PostgreSQL connection string |
| `ANTHROPIC_API_KEY` | Claude API key |
| `GMAIL_CLIENT_ID/SECRET` | Gmail OAuth2 credentials |
| `TELEGRAM_BOT_TOKEN` | Your Telegram bot token |
| `TELEGRAM_CHAT_ID` | Your personal Telegram chat ID |
| `WORK_CALENDAR_URL` | (Optional) ICS feed URL for a work/Outlook calendar |

## AI personas

Alex Hartwell operates two AI personas:

**Personal voice** (`send_as: "self"`) — ghostwrites as you. Used for emails from friends, family, or anyone you have a close direct relationship with. Casual, direct, no filler.

**Alex Hartwell EA** (`send_as: "alex"`) — writes as your Executive Assistant. Used for professional outreach, scheduling with people you don't know well, or any context where an assistant intermediary is natural. Professional but warm, never stiff.

Claude picks the appropriate persona automatically based on account type and sender relationship.

## Personalisation

Set `USER_FULL_NAME` in your `.env` file and Alex Hartwell will refer to you by name throughout — in system prompts, email sign-offs, calendar event titles, and Telegram messages.

## Database inspection

```bash
npx prisma studio
```

Opens a browser UI to browse threads, actions, and email accounts.
