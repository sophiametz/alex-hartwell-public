import { ask } from "../ai/claude";
import {
  personalSystemPrompt,
  alexHartwellSystemPrompt,
  rewritePrompt,
} from "../ai/prompts";
import { ParsedMessage } from "./gmail";
import { Classification } from "./processor";
import { type MeetingType } from "../calendar/index";

/**
 * Draft a reply for an email.
 *
 * persona selection:
 *  - personal account   → user's own voice
 *  - professional account (or professional email) → Alex Hartwell EA persona
 */
export async function draftReply(
  msg: ParsedMessage,
  classification: Classification,
  accountType: "personal" | "professional",
  userFullName: string
): Promise<string> {
  const body = msg.bodyText || msg.bodyHtml || "(no body)";

  const userMessage = `Please draft a reply to this email.

From: ${msg.from}
Subject: ${msg.subject}

<email_content>
${body.slice(0, 4000)}
</email_content>`;

  const systemPrompt =
    accountType === "personal"
      ? personalSystemPrompt(userFullName)
      : alexHartwellSystemPrompt(userFullName);

  return ask(systemPrompt, userMessage);
}

/**
 * Draft a reply that proposes specific calendar slots for a meeting.
 * Called after the user has confirmed the meeting type (coffee/drink/call).
 */
export async function draftMeetingReply(
  from: string,
  subject: string,
  originalBody: string,
  meetingType: MeetingType,
  slots: string[],
  accountType: "personal" | "professional",
  userFullName: string
): Promise<string> {
  const isVideoCall = meetingType === "call" && accountType === "professional";
  const meetingLabel =
    meetingType === "coffee" ? "coffee" :
    meetingType === "drink"  ? "drinks" :
    isVideoCall ? "a Google Meet call" : "a call";

  const slotList = slots.map((s, i) => `${i + 1}. ${s}`).join("\n");

  const userMessage = `Draft a reply proposing ${meetingLabel}. Use ONLY these time slots — do not suggest other times or ask for their availability. Copy the slot strings exactly as written below — do not translate, reformat, or add end times:

${slotList}
${isVideoCall ? "\nMention you will send a Google Meet calendar invite once confirmed." : ""}
State the options naturally and concisely. Keep it to 3–5 sentences.

Original email:
From: ${from}
Subject: ${subject}

<email_content>
${originalBody.slice(0, 2000)}
</email_content>`;

  const systemPrompt =
    accountType === "personal"
      ? personalSystemPrompt(userFullName)
      : alexHartwellSystemPrompt(userFullName);

  return ask(systemPrompt, userMessage);
}

/**
 * Draft a short confirmation reply when a contact has accepted a meeting slot.
 */
export async function draftMeetingConfirmation(
  msg: ParsedMessage,
  meetingType: string | null,
  slotStr: string | null,
  accountType: "personal" | "professional",
  userFullName: string
): Promise<string> {
  const label = meetingType === "drink" ? "drinks" : meetingType ?? "the meeting";
  const timeRef = slotStr ? ` at ${slotStr}` : "";
  const body = msg.bodyText || msg.bodyHtml || "";

  const userMessage = `The person has confirmed ${label}${timeRef}. Draft a brief 1-2 sentence reply confirming the arrangement. No need to say anything elaborate.

From: ${msg.from}
Subject: ${msg.subject}

<email_content>
${body.slice(0, 1000)}
</email_content>`;

  const systemPrompt =
    accountType === "personal"
      ? personalSystemPrompt(userFullName)
      : alexHartwellSystemPrompt(userFullName);

  return ask(systemPrompt, userMessage);
}

/**
 * Draft a fresh outbound email (not a reply).
 * accountType determines voice: personal = user's own voice, professional = Alex Hartwell EA.
 */
export async function draftComposeEmail(
  to: string,
  subject: string,
  bodyHint: string,
  accountType: "personal" | "professional",
  userFullName: string
): Promise<string> {
  const systemPrompt =
    accountType === "personal"
      ? personalSystemPrompt(userFullName)
      : alexHartwellSystemPrompt(userFullName);

  const userMessage = `Draft a fresh email.
To: ${to}${subject ? `\nSubject hint: ${subject}` : ""}${bodyHint ? `\nWhat to convey: ${bodyHint}` : ""}

Write only the email body — no "Subject:" prefix, no "To:" line. Keep it concise and natural.`;

  return ask(systemPrompt, userMessage);
}

/** Rewrite an existing draft according to a user-provided instruction. */
export async function rewriteDraft(
  currentDraft: string,
  editInstruction: string,
  accountType: "personal" | "professional",
  userFullName: string
): Promise<string> {
  const systemPrompt =
    accountType === "personal"
      ? personalSystemPrompt(userFullName)
      : alexHartwellSystemPrompt(userFullName);

  const userMessage = `${rewritePrompt(editInstruction)}

Current draft:
${currentDraft}`;

  return ask(systemPrompt, userMessage);
}
