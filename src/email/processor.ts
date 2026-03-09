import { askJSON } from "../ai/claude";
import { CLASSIFY_PROMPT } from "../ai/prompts";
import { ParsedMessage } from "./gmail";

export interface Classification {
  category: "personal" | "professional" | "noise";
  priority: "high" | "normal" | "low";
  summary: string;
  requiresReply: boolean;
  requiresMeeting: boolean;
  isMeetingAcceptance: boolean;
  actionItems: string[];
}

/** Classify and summarise an email using Claude. */
export async function classifyEmail(msg: ParsedMessage): Promise<Classification> {
  const body = msg.bodyText || msg.bodyHtml || "(no body)";

  const userMessage = `
From: ${msg.from}
To: ${msg.to}
Subject: ${msg.subject}
Date: ${msg.date}

<email_content>
${body.slice(0, 4000)}
</email_content>`;

  return askJSON<Classification>(CLASSIFY_PROMPT, userMessage);
}
