/**
 * Telegram inbound message handler — tool-use architecture.
 *
 * Instead of a fragile intent classifier + switch statement, the handler:
 * 1. Fetches current pending actions and builds a system prompt that includes them
 * 2. Passes conversation history + tools to Claude
 * 3. Claude decides which tool(s) to call based on full context
 * 4. Tools are executed and results returned to Claude
 * 5. Claude produces a plain-text response
 *
 * This eliminates the "unknown intent" dead-end, the approval loop, and the
 * capability hallucination problems from the previous architecture.
 */

import Anthropic from "@anthropic-ai/sdk";
import { prisma } from "../db/client";
import { rewriteDraft, draftComposeEmail } from "../email/drafter";
import { getGmailClient, sendEmail } from "../email/gmail";
import { sendApprovalRequest, sendNotification } from "./client";
import { config } from "../config";
import { chatWithTools, askJSON } from "../ai/claude";
import { searchAllAccounts, resolveContactEmail, readEmailBody } from "../email/search";
import { addUserMessage, addAssistantMessage, getHistory } from "./conversation";
import { lookupApproval, registerApproval } from "./approvalMap";
import { lookupFyi, type FyiContext } from "./fyiMap";
import { createTodoistTask } from "../integrations/todoist";
import { getGoogleCalendarEvents, createCalendarEvent } from "../calendar/google";

// ---------------------------------------------------------------------------
// Tool definitions
// ---------------------------------------------------------------------------

const TOOLS: Anthropic.Tool[] = [
  {
    name: "list_pending_drafts",
    description:
      "List all email drafts currently pending approval. Call this when you need to see what's in the queue — e.g. when the user says 'yes'/'send it' and you're not sure which draft they mean, or to check if a specific draft is still pending.",
    input_schema: {
      type: "object" as const,
      properties: {},
      required: [],
    },
  },
  {
    name: "send_draft",
    description:
      "Approve and send a pending email draft. Use when the user says yes, send it, looks good, go ahead, approve, or similar.",
    input_schema: {
      type: "object" as const,
      properties: {
        action_id: { type: "string", description: "The ID of the pending action to approve and send" },
      },
      required: ["action_id"],
    },
  },
  {
    name: "reject_draft",
    description:
      "Discard a pending email draft without sending. Use when the user says no, cancel, don't send, reject, or similar.",
    input_schema: {
      type: "object" as const,
      properties: {
        action_id: { type: "string", description: "The ID of the pending action to discard" },
      },
      required: ["action_id"],
    },
  },
  {
    name: "edit_draft",
    description:
      "Rewrite a pending email draft according to the user's instructions. Use for requests like 'make it shorter', 'more formal', 'add X', etc.",
    input_schema: {
      type: "object" as const,
      properties: {
        action_id: { type: "string", description: "The ID of the pending action to edit" },
        instruction: {
          type: "string",
          description: "Specific edit instruction, e.g. 'make it more concise' or 'add that I'll follow up next week'",
        },
      },
      required: ["action_id", "instruction"],
    },
  },
  {
    name: "search_email",
    description:
      "Search the user's Gmail inbox to answer questions about emails, senders, threads, attachments, etc.",
    input_schema: {
      type: "object" as const,
      properties: {
        question: { type: "string", description: "Natural language search question about emails" },
      },
      required: ["question"],
    },
  },
  {
    name: "read_email",
    description:
      "Fetch and return the full body content of a specific email. Use when the user wants to know what an email says, asks to read/show/summarise a particular email, or asks about specific content (e.g. 'what did Sarah say about the contract?', 'read the email from James', 'show me the NDA email').",
    input_schema: {
      type: "object" as const,
      properties: {
        description: {
          type: "string",
          description: "Description or search query identifying the email, e.g. 'the email from Sarah about the NDA' or 'latest email from James'",
        },
      },
      required: ["description"],
    },
  },
  {
    name: "create_calendar_event",
    description:
      "Create a Google Calendar event. Use when the user asks to add a meeting to their calendar, e.g. 'create a calendar event', 'add this to my calendar', 'send and create a calendar event'. Extract the meeting details (title, time, attendee) from the draft or conversation context.",
    input_schema: {
      type: "object" as const,
      properties: {
        title: { type: "string", description: "Event title that makes sense for both participants, e.g. 'Coffee — [Name] & [Contact]', 'Drinks — [Name] & [Contact]', 'Call — [Name] & [Contact]'. Use full first names, never just 'Coffee with X'." },
        start_iso: { type: "string", description: "Start datetime in ISO 8601, e.g. 2026-03-10T10:00:00Z" },
        end_iso: { type: "string", description: "End datetime in ISO 8601" },
        attendee_email: { type: "string", description: "Email address of the other person (optional)" },
      },
      required: ["title", "start_iso", "end_iso"],
    },
  },
  {
    name: "compose_email",
    description:
      "Draft a fresh outbound email (not a reply to an existing thread) for the user's review and approval before sending.",
    input_schema: {
      type: "object" as const,
      properties: {
        to: { type: "string", description: "Recipient name or email address" },
        subject: { type: "string", description: "Subject line hint (optional)" },
        body_hint: { type: "string", description: "What the email should say or convey" },
      },
      required: ["to"],
    },
  },
  {
    name: "get_calendar",
    description:
      "Fetch the user's calendar events to answer questions about their schedule. Use for questions like 'what do I have tomorrow', 'do I have anything Thursday afternoon', etc.",
    input_schema: {
      type: "object" as const,
      properties: {
        question: {
          type: "string",
          description: "Natural language question about the user's schedule",
        },
      },
      required: ["question"],
    },
  },
  {
    name: "add_task",
    description:
      "Add a task to the user's Todoist. Use when they say 'add this to my to-do list', 'remind me to', 'add a task', etc.",
    input_schema: {
      type: "object" as const,
      properties: {
        task: {
          type: "string",
          description: "The task to add — short, actionable, e.g. 'Review NDA from Stripe'",
        },
      },
      required: ["task"],
    },
  },
  {
    name: "clear_queue",
    description:
      "Reject and clear all currently pending email drafts and approvals. Use when the user says 'clear all pending', 'start fresh', 'dismiss everything'.",
    input_schema: {
      type: "object" as const,
      properties: {},
      required: [],
    },
  },
];

// ---------------------------------------------------------------------------
// Pending action shape (what we pass to buildSystemPrompt)
// ---------------------------------------------------------------------------

type PendingAction = {
  id: string;
  type: string;
  status: string;
  draftContent: string | null;
  composeTo: string | null;
  composeSubject: string | null;
  meetingType: string | null;
  sendAs?: string | null;
  createdAt: Date;
  thread: {
    id: string;
    gmailId: string;
    from: string;
    subject: string;
    priority: string | null;
    originalBody: string | null;
    account: { email: string; type: string; sendingEmail: string | null };
  } | null;
};

// ---------------------------------------------------------------------------
// Main entry point
// ---------------------------------------------------------------------------

export async function handleInboundTelegram(
  chatId: number,
  messageText: string,
  replyToMessageId?: number
): Promise<void> {
  if (chatId !== config.TELEGRAM_CHAT_ID) {
    console.warn(`[telegram] Message from unauthorised chat ID: ${chatId}`);
    return;
  }

  addUserMessage(messageText);

  // Fetch pending actions and auto-expire stale ones (> 48h)
  const allPending = await prisma.action.findMany({
    where: { status: { in: ["pending", "pending_meeting_type"] } },
    include: { thread: { include: { account: true } } },
    orderBy: { createdAt: "desc" },
    take: 10,
  });

  const cutoff = new Date(Date.now() - 48 * 60 * 60 * 1000);
  const staleIds = allPending.filter((a) => a.createdAt < cutoff).map((a) => a.id);
  if (staleIds.length > 0) {
    await prisma.action.updateMany({
      where: { id: { in: staleIds } },
      data: { status: "rejected" },
    }).catch(() => {});
  }

  const pendingActions: PendingAction[] = allPending.filter((a) => !staleIds.includes(a.id));

  // If the user replied to a specific Telegram message, resolve its action ID.
  // If that action isn't in the top-10 pendingActions query (timing or query miss),
  // fetch it directly so Claude always has context about what the user is replying to.
  let directActionHint: string | undefined;
  let fyiContext: FyiContext | undefined;
  if (replyToMessageId) {
    directActionHint = await lookupApproval(replyToMessageId);
    if (directActionHint) {
      const alreadyLoaded = pendingActions.find((a) => a.id === directActionHint);
      if (!alreadyLoaded) {
        const direct = await prisma.action.findUnique({
          where: { id: directActionHint },
          include: { thread: { include: { account: true } } },
        });
        if (direct && ["pending", "pending_meeting_type"].includes(direct.status)) {
          pendingActions.unshift(direct as unknown as PendingAction);
        } else {
          directActionHint = undefined;
        }
      }
    }
    // If not an approval message, check if it was a FYI notification
    if (!directActionHint) {
      fyiContext = lookupFyi(replyToMessageId);
    }
  }

  const userFullName = process.env.USER_FULL_NAME ?? "the Principal";
  const systemPrompt = buildSystemPrompt(userFullName, directActionHint, fyiContext);

  try {
    const response = await chatWithTools(
      systemPrompt,
      getHistory(),
      TOOLS,
      (name, input) => executeTool(name, input, pendingActions)
    );
    addAssistantMessage(response);
    await sendNotification(response);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("[handler] Tool loop failed:", err);
    await sendNotification(`Something went wrong: ${msg}`).catch(() => {});
  }
}

// ---------------------------------------------------------------------------
// System prompt — includes current pending actions so Claude can reference them
// ---------------------------------------------------------------------------

function buildSystemPrompt(userFullName: string, directActionHint?: string, fyiContext?: FyiContext): string {
  const today = new Date().toISOString().slice(0, 10);

  const hintLine = directActionHint
    ? `\n⚡ DIRECT REPLY CONTEXT: ${userFullName} is replying to the approval message for action id:${directActionHint}. Unless their message clearly refers to something else, use id:${directActionHint} — call send_draft / reject_draft / edit_draft with action_id="${directActionHint}" directly.\n`
    : fyiContext
    ? `\n⚡ FYI REPLY CONTEXT: ${userFullName} is replying to a FYI notification about this email:
  From: ${fyiContext.from}
  Subject: ${fyiContext.subject}
  Body snippet: ${fyiContext.originalBody.slice(0, 300)}
Their instruction applies to this email/sender. Draft a reply with compose_email, add a task, or take whatever action they're requesting.\n`
    : "";

  return `You are Alex Hartwell, AI Executive Assistant to ${userFullName}. Today is ${today}.
You communicate with ${userFullName} via Telegram. Reply in plain text — no markdown, no bullet points.
Never claim to have done something you have not. Never mention AI or automation.
Be concise and direct — this is a chat, not an email.

YOUR TOOLS:
• list_pending_drafts — see all drafts awaiting approval
• send_draft / reject_draft / edit_draft — manage pending email drafts
• compose_email — draft a fresh outbound email for approval
• search_email — find emails (returns snippets/metadata)
• read_email — fetch and read the full body of a specific email
• create_calendar_event — add a meeting to Google Calendar
• get_calendar — look up calendar events
• add_task — add to Todoist
• clear_queue — reject all pending drafts
${hintLine}
Use conversation history to understand what drafts are in flight. When it's unclear which draft ${userFullName} means, call list_pending_drafts first rather than guessing. After executing a tool, give a short plain confirmation.`;
}

// ---------------------------------------------------------------------------
// Tool executor — called by chatWithTools for each tool Claude invokes
// ---------------------------------------------------------------------------

async function executeTool(
  name: string,
  input: Record<string, unknown>,
  pendingActions: PendingAction[]
): Promise<string> {
  switch (name) {
    // -----------------------------------------------------------------------
    case "send_draft": {
      const actionId = input.action_id as string;
      const action = await prisma.action.findUnique({
        where: { id: actionId },
        include: { thread: { include: { account: true } } },
      });
      if (!action) return `No action found with id ${actionId}.`;
      if (!["pending", "pending_meeting_type"].includes(action.status)) {
        return `Action ${actionId} has already been ${action.status} — nothing to send.`;
      }

      if (action.type === "compose") {
        const accounts = await prisma.emailAccount.findMany({ orderBy: { createdAt: "asc" } });
        const account = accounts.find((a) => a.type === "personal") ?? accounts[0];
        if (!account) return "No email account found.";
        await executeCompose(
          action.id,
          account.email,
          action.composeTo ?? "",
          action.composeSubject ?? "",
          action.draftContent ?? ""
        );
        return `Email sent to ${action.composeTo}.`;
      } else {
        if (!action.thread) return "Thread not found for this action.";
        const { thread } = action;
        await executeApproval(
          action.id,
          thread.gmailId,
          thread.account.email,
          thread.account.sendingEmail,
          action.draftContent ?? "",
          thread.originalBody ?? undefined,
          ((action as unknown as PendingAction).sendAs ?? "alex") as "alex" | "self"
        );
        return `Reply sent to ${thread.from} re: "${thread.subject}".`;
      }
    }

    // -----------------------------------------------------------------------
    case "reject_draft": {
      const actionId = input.action_id as string;
      const action =
        pendingActions.find((a) => a.id === actionId) ??
        (await prisma.action.findUnique({ where: { id: actionId }, include: { thread: true } }));
      if (!action) return `No action found with id ${actionId}.`;
      await prisma.action.update({ where: { id: actionId }, data: { status: "rejected" } });
      const label = (action as PendingAction).thread?.subject ?? action.composeSubject ?? actionId;
      return `Draft for "${label}" discarded.`;
    }

    // -----------------------------------------------------------------------
    case "edit_draft": {
      const actionId = input.action_id as string;
      const instruction = input.instruction as string;
      const action = await prisma.action.findUnique({
        where: { id: actionId },
        include: { thread: { include: { account: true } } },
      });
      if (!action) return `No action found with id ${actionId}.`;
      if (!["pending", "pending_meeting_type"].includes(action.status)) {
        return `Action ${actionId} has already been ${action.status}.`;
      }

      const accounts = await prisma.emailAccount.findMany({ orderBy: { createdAt: "asc" } });
      const account =
        action.thread?.account ??
        accounts.find((a) => a.type === "personal") ??
        accounts[0];
      if (!account) return "No account found.";

      const userFullName = process.env.USER_FULL_NAME ?? "the Principal";
      const newDraft = await rewriteDraft(
        action.draftContent ?? "",
        instruction,
        account.type as "personal" | "professional",
        userFullName
      );

      await prisma.action.update({
        where: { id: actionId },
        data: { draftContent: newDraft, status: "pending" },
      });

      const isCompose = action.type === "compose";
      const telegramMessageId = await sendApprovalRequest({
        actionId: action.id,
        from: isCompose ? (action.composeTo ?? "") : (action.thread?.from ?? ""),
        subject: isCompose ? (action.composeSubject ?? "") : (action.thread?.subject ?? ""),
        summary: `Edited: ${instruction}`,
        priority:
          (action.thread?.priority as "high" | "normal" | "low" | undefined) ?? "normal",
        draft: newDraft,
        compose: isCompose,
        sendAs: ((action as unknown as PendingAction).sendAs as "alex" | "self" | undefined) ?? "alex",
        accountEmail: action.thread?.account.email,
      });
      if (telegramMessageId) registerApproval(telegramMessageId, action.id);

      addAssistantMessage(
        [
          `📧 Draft rewritten — action id:${action.id}`,
          `Edit instruction: ${instruction}`,
          ``,
          `New draft:`,
          newDraft,
        ].join("\n")
      );

      return `Draft rewritten per instruction. New version sent for approval.`;
    }

    // -----------------------------------------------------------------------
    case "search_email": {
      const question = input.question as string;
      const { results, queriesUsed } = await searchAllAccounts(question);
      if (results.length === 0) {
        return `No emails found. Queries tried: ${queriesUsed.join(" | ")}`;
      }
      return results
        .map(
          (r) =>
            `[${r.accountEmail}] "${r.subject}" | from: ${r.from} | ${r.date}\n  ${r.snippet}`
        )
        .join("\n\n");
    }

    // -----------------------------------------------------------------------
    case "read_email": {
      const description = input.description as string;
      const result = await readEmailBody(description);
      if (!result.found) {
        return `Couldn't find an email matching "${description}".`;
      }
      return `From: ${result.from}\nSubject: ${result.subject}\nDate: ${result.date}\n\n${result.body}`;
    }

    // -----------------------------------------------------------------------
    case "compose_email": {
      const to = input.to as string;
      const subject = input.subject as string | undefined;
      const bodyHint = input.body_hint as string | undefined;
      const result = await handleCompose(to, subject, bodyHint);
      return result;
    }

    // -----------------------------------------------------------------------
    case "create_calendar_event": {
      const title = input.title as string;
      const startIso = input.start_iso as string;
      const endIso = input.end_iso as string;
      const attendeeEmail = input.attendee_email as string | undefined;
      try {
        const start = new Date(startIso);
        const end = new Date(endIso);
        if (isNaN(start.getTime()) || isNaN(end.getTime())) {
          return "Invalid date — could not create the calendar event. Can you clarify the date and time?";
        }
        const accounts = await prisma.emailAccount.findMany({ orderBy: { createdAt: "asc" } });
        const account = accounts[0];
        if (!account) return "No email accounts connected.";
        await createCalendarEvent(account.email, title, start, end, attendeeEmail);
        return `Calendar event created: "${title}" on ${start.toUTCString()}.`;
      } catch (err) {
        return `Failed to create calendar event: ${(err as Error).message}`;
      }
    }

    // -----------------------------------------------------------------------
    case "get_calendar": {
      const question = input.question as string;
      const todayStr = new Date().toISOString().slice(0, 10);

      let fromDate: Date, toDate: Date;
      try {
        const range = await askJSON<{ from: string; to: string }>(
          `Parse the time range from this calendar question. Today is ${todayStr} UTC.
Return ONLY JSON with "from" and "to" as ISO 8601 datetime strings.
Examples: "today" → today 00:00 to 23:59 UTC, "this week" → today to end of Sunday.`,
          question
        );
        fromDate = new Date(range.from);
        toDate = new Date(range.to);
      } catch {
        fromDate = new Date();
        toDate = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
      }

      const accounts = await prisma.emailAccount.findMany();
      const allEvents: Array<{
        summary: string;
        start: Date;
        end: Date;
        allDay: boolean;
      }> = [];

      await Promise.all(
        accounts.map(async (acc) => {
          const events = await getGoogleCalendarEvents(acc.email, fromDate, toDate).catch(() => []);
          allEvents.push(...events);
        })
      );

      // Deduplicate by summary + start time
      const seen = new Set<string>();
      const unique = allEvents
        .filter((e) => {
          const key = `${e.summary}|${e.start.toISOString()}`;
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        })
        .sort((a, b) => a.start.getTime() - b.start.getTime());

      if (unique.length === 0) return "No events found in this period.";

      return unique
        .map((e) => {
          if (e.allDay) return `• ${e.summary} (all day, ${e.start.toISOString().slice(0, 10)})`;
          const s = e.start.toUTCString().replace(" GMT", " UTC");
          const en = e.end.toUTCString().replace(" GMT", " UTC");
          return `• ${e.summary} — ${s} to ${en}`;
        })
        .join("\n");
    }

    // -----------------------------------------------------------------------
    case "add_task": {
      const task = input.task as string;
      console.log("[tools] add_task:", task);
      const success = await createTodoistTask(task);
      if (success) return `Task added to Todoist: "${task}"`;
      return `Failed to add task to Todoist — check the API token in Railway environment variables.`;
    }

    // -----------------------------------------------------------------------
    case "clear_queue": {
      const result = await prisma.action.updateMany({
        where: { status: { in: ["pending", "pending_meeting_type"] } },
        data: { status: "rejected" },
      });
      if (result.count === 0) return "No pending actions to clear.";
      return `Cleared ${result.count} pending action${result.count === 1 ? "" : "s"}.`;
    }

    // -----------------------------------------------------------------------
    case "list_pending_drafts": {
      const actions = await prisma.action.findMany({
        where: { status: { in: ["pending", "pending_meeting_type"] } },
        include: { thread: true },
        orderBy: { createdAt: "desc" },
        take: 10,
      });
      if (actions.length === 0) return "No pending drafts.";
      return actions
        .map((a) => {
          const isCompose = a.type === "compose";
          const who = isCompose
            ? `→ ${a.composeTo} | subj: "${a.composeSubject ?? "(none)"}"`
            : `← ${a.thread?.from ?? "?"} | subj: "${a.thread?.subject ?? "?"}"`;
          const preview = a.draftContent
            ? `"${a.draftContent.slice(0, 120).replace(/\n/g, " ")}${a.draftContent.length > 120 ? "…" : ""}"`
            : "(no draft yet)";
          return `id:${a.id} | ${who}\n  draft: ${preview}`;
        })
        .join("\n\n");
    }

    default:
      return `Unknown tool: ${name}`;
  }
}

// ---------------------------------------------------------------------------
// Draft a fresh outbound email — resolves name to email, drafts, queues for approval
// Returns a string result for the tool executor
// ---------------------------------------------------------------------------

async function handleCompose(
  to: string,
  subject?: string,
  bodyHint?: string
): Promise<string> {
  // If not an email address, search past correspondence for the address
  let toEmail = to;
  let displayName = to;
  if (!to.includes("@")) {
    await sendNotification("Looking up contact…");
    const contact = await resolveContactEmail(to);
    if (contact) {
      toEmail = contact.email;
      displayName = contact.displayName || to;
    } else {
      return `Couldn't find an email address for "${to}" in past correspondence. Can you provide the email address?`;
    }
  }

  const accounts = await prisma.emailAccount.findMany({ orderBy: { createdAt: "asc" } });
  const account = accounts.find((a) => a.type === "personal") ?? accounts[0];
  if (!account) return "No email accounts connected.";

  await sendNotification("Drafting…");

  const userFullName = process.env.USER_FULL_NAME ?? "the Principal";
  const draft = await draftComposeEmail(
    toEmail,
    subject ?? "",
    bodyHint ?? "",
    account.type as "personal" | "professional",
    userFullName
  );

  const resolvedSubject = subject?.trim() || draft.split("\n")[0].slice(0, 60);

  const action = await prisma.action.create({
    data: {
      type: "compose",
      status: "pending",
      composeTo: toEmail,
      composeSubject: resolvedSubject,
      draftContent: draft,
    },
  });

  const telegramMessageId = await sendApprovalRequest({
    actionId: action.id,
    from: `${displayName} <${toEmail}>`,
    subject: resolvedSubject,
    summary: bodyHint ?? "Fresh outbound email",
    priority: "normal",
    draft,
    compose: true,
  });
  if (telegramMessageId) registerApproval(telegramMessageId, action.id);

  addAssistantMessage(
    [
      `📧 Draft composed — action id:${action.id}`,
      `To: ${displayName} <${toEmail}>`,
      `Subject: ${resolvedSubject}`,
      ``,
      `Draft:`,
      draft,
    ].join("\n")
  );

  return `Draft composed to ${displayName} <${toEmail}>. Sent for approval.`;
}

// ---------------------------------------------------------------------------
// Send an approved reply
// ---------------------------------------------------------------------------

async function executeApproval(
  actionId: string,
  gmailThreadId: string,
  accountEmail: string,
  sendingEmail: string | null,
  draftContent: string,
  originalBody?: string,
  sendAs: "alex" | "self" = "alex"
): Promise<void> {
  const thread = await prisma.thread.findFirst({ where: { gmailId: gmailThreadId } });
  if (!thread) throw new Error("Thread not found in database");

  // "self" = send from user's own account; "alex" = send from EA address if configured.
  // Always authenticate with the user's own account first, then attempt the EA account.
  // If the EA email is not an OAuth account in the DB (common when EA email is not set up),
  // fall back to sending from the user's own account so the email is never silently dropped.
  let gmail = await getGmailClient(accountEmail);
  let actualSenderEmail = accountEmail;

  if (sendAs === "alex" && sendingEmail != null) {
    try {
      gmail = await getGmailClient(sendingEmail);
      actualSenderEmail = sendingEmail;
    } catch {
      console.warn(`[handler] EA account ${sendingEmail} not in DB — sending from ${accountEmail} instead`);
    }
  }

  const threadIdForSend = actualSenderEmail === accountEmail ? gmailThreadId : undefined;
  // Cc user only when Alex is sending from a different (EA) account
  const cc = actualSenderEmail !== accountEmail ? accountEmail : undefined;
  console.log(`[handler] Sending from ${actualSenderEmail} to ${thread.from}, threadId=${threadIdForSend ?? "none"}`);
  await sendEmail(gmail, thread.from, `Re: ${thread.subject}`, draftContent, threadIdForSend, originalBody, undefined, cc);

  await prisma.action.update({
    where: { id: actionId },
    data: { status: "sent" },
  }).catch((e) => console.error("[handler] DB update failed:", e));
}

// ---------------------------------------------------------------------------
// Send a composed fresh email
// ---------------------------------------------------------------------------

async function executeCompose(
  actionId: string,
  accountEmail: string,
  to: string,
  subject: string,
  draftContent: string
): Promise<void> {
  const gmail = await getGmailClient(accountEmail);
  await sendEmail(gmail, to, subject, draftContent);

  await prisma.action.update({
    where: { id: actionId },
    data: { status: "sent" },
  }).catch((e) => console.error("[compose] DB update failed:", e));
}
