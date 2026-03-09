import { prisma } from "../db/client";
import { getGmailClient, fetchMessage } from "./gmail";
import { askJSON, chat } from "../ai/claude";
import { getAssistantSystemPrompt } from "../ai/prompts";

export interface SearchResult {
  messageId: string;
  threadId: string;
  subject: string;
  from: string;
  to: string;
  date: string;
  snippet: string;
  accountEmail: string;
}

const SEARCH_TIMEOUT_MS = 20_000; // 20 second hard limit

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) =>
      setTimeout(() => reject(new Error(`Timeout: ${label} took longer than ${ms}ms`)), ms)
    ),
  ]);
}

// ---------------------------------------------------------------------------
// Fetch messages for a single account + query (metadata only)
// ---------------------------------------------------------------------------
async function searchAccount(
  accountEmail: string,
  query: string,
  max: number
): Promise<SearchResult[]> {
  const gmail = await getGmailClient(accountEmail);
  const listRes = await gmail.users.messages.list({ userId: "me", q: query, maxResults: max });
  const messages = listRes.data.messages ?? [];
  if (messages.length === 0) return [];

  const settled = await Promise.allSettled(
    messages.map(async (m) => {
      if (!m.id) return null;
      const msgRes = await gmail.users.messages.get({
        userId: "me",
        id: m.id,
        format: "metadata",
        metadataHeaders: ["From", "To", "Subject", "Date"],
      });
      const headers = msgRes.data.payload?.headers ?? [];
      const h = (name: string) =>
        headers.find((hh) => hh.name?.toLowerCase() === name.toLowerCase())?.value ?? "";

      // Normalize date to UTC ISO so Claude doesn't misread timezone offsets
      // e.g. "18:00 +0100" and "17:30 +0000" are the same moment — raw strings mislead
      const rawDate = h("date");
      const parsedDate = new Date(rawDate);
      const normalizedDate = isNaN(parsedDate.getTime()) ? rawDate : parsedDate.toISOString();

      return {
        messageId: m.id,
        threadId: msgRes.data.threadId ?? "",
        subject: h("subject"),
        from: h("from"),
        to: h("to"),
        date: normalizedDate,
        snippet: msgRes.data.snippet ?? "",
        accountEmail,
      } as SearchResult;
    })
  );

  return settled
    .filter((r): r is PromiseFulfilledResult<SearchResult> => r.status === "fulfilled" && r.value !== null)
    .map((r) => r.value);
}

// ---------------------------------------------------------------------------
// Generate 2-3 query variations (broad, bilingual, includes sent)
// ---------------------------------------------------------------------------
async function buildQueryVariations(question: string): Promise<string[]> {
  const today = new Date().toISOString().slice(0, 10);

  const prompt = `Generate 1-3 Gmail search queries to find emails matching this question.

Rules:
- ALWAYS include "in:anywhere" — this covers inbox AND sent AND all folders
- Use OR for synonyms and translations (French/English)
- Keep queries BROAD — fewer constraints = better recall
- For "did I reply / did I send" questions, bias toward in:sent
- For people described by role, think what words appear in their emails/signatures
- Max 3 queries, each covering a different angle

Today: ${today}

Return JSON only: {"queries": ["...", "..."]}

Examples:
"did I reply to Maître Ulrich?" → {"queries":["to:ulrich in:sent","from:ulrich in:anywhere"]}
"email from a French lawyer" → {"queries":["avocat OR maître OR cabinet in:anywhere","lawyer OR legal OR counsel in:anywhere"]}
"invoice from Amazon" → {"queries":["from:amazon facture OR invoice in:anywhere"]}
"latest email to Sarah" → {"queries":["to:sarah in:sent"]}`;

  try {
    const result = await askJSON<{ queries: string[] }>(prompt, question);
    const queries = result.queries.slice(0, 3);
    console.log(`[search] Queries for "${question}":`, queries);
    return queries;
  } catch {
    return [`${question.replace(/[^\w\s@.àáâãäçèéêëìíîïòóôõöùúûü]/gi, "").trim()} in:anywhere`];
  }
}

// ---------------------------------------------------------------------------
// Semantic filter — Claude picks the genuinely relevant results
// ---------------------------------------------------------------------------
async function semanticFilter(question: string, candidates: SearchResult[]): Promise<SearchResult[]> {
  if (candidates.length === 0) return [];
  if (candidates.length <= 3) return candidates; // small set, skip filter

  const list = candidates.map((r, i) =>
    `[${i}] ${r.accountEmail} | from: ${r.from} | to: ${r.to} | subject: "${r.subject}" | ${r.date} | ${r.snippet}`
  ).join("\n");

  try {
    const result = await askJSON<{ matches: number[] }>(
      `Pick the email indices most relevant to the question. Return JSON: {"matches": [0, 2, ...]}. Be generous — include anything plausible.`,
      `Question: "${question}"\n\nEmails:\n${list}`
    );
    return result.matches
      .filter((i) => i >= 0 && i < candidates.length)
      .map((i) => candidates[i]);
  } catch {
    return candidates;
  }
}

// ---------------------------------------------------------------------------
// Contact resolution — find an email address by name from past correspondence
// ---------------------------------------------------------------------------
export async function resolveContactEmail(
  name: string
): Promise<{ email: string; displayName: string } | null> {
  const accounts = await prisma.emailAccount.findMany();
  const nameLower = name.toLowerCase();

  for (const account of accounts) {
    const gmail = await getGmailClient(account.email);
    const listRes = await gmail.users.messages.list({
      userId: "me",
      q: `${name} in:anywhere`,
      maxResults: 10,
    }).catch(() => ({ data: { messages: [] as { id?: string }[] } }));

    for (const msg of listRes.data.messages ?? []) {
      if (!msg.id) continue;
      const full = await gmail.users.messages.get({
        userId: "me",
        id: msg.id,
        format: "metadata",
        metadataHeaders: ["From", "To"],
      }).catch(() => null);

      if (!full) continue;

      for (const h of full.data.payload?.headers ?? []) {
        if (!h.value || (h.name !== "From" && h.name !== "To")) continue;
        // Skip our own accounts
        if (accounts.some((a) => h.value!.includes(a.email))) continue;

        if (h.value.toLowerCase().includes(nameLower)) {
          // "Display Name <email@domain.com>" format
          const match = h.value.match(/^([^<]*)<([^>]+)>/);
          if (match) {
            return { displayName: match[1].trim(), email: match[2].trim() };
          }
          // Plain email address
          if (h.value.includes("@")) {
            return { displayName: name, email: h.value.trim() };
          }
        }
      }
    }
  }

  return null;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------
export async function searchAllAccounts(
  question: string
): Promise<{ results: SearchResult[]; queriesUsed: string[] }> {
  const accounts = await prisma.emailAccount.findMany();

  const queries = await withTimeout(
    buildQueryVariations(question),
    15_000,
    "query generation"
  );

  // Run sequentially per query to avoid hammering the API
  // Each query runs across all accounts in parallel (that's fine — 4 accounts)
  const allResults: SearchResult[] = [];

  for (const query of queries) {
    const batchResults = await withTimeout(
      Promise.all(
        accounts.map((account) =>
          searchAccount(account.email, query, 15).catch(() => [] as SearchResult[])
        )
      ),
      25_000,
      `search "${query}"`
    ).catch(() => [] as SearchResult[][]);

    for (const batch of batchResults) {
      allResults.push(...batch);
    }
  }

  // Deduplicate
  const seen = new Set<string>();
  const candidates: SearchResult[] = [];
  for (const r of allResults) {
    if (!seen.has(r.messageId)) {
      seen.add(r.messageId);
      candidates.push(r);
    }
  }

  candidates.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());

  // If semantic filter times out or fails, return all candidates rather than
  // an arbitrary top-5 slice — better to give Claude more context than to
  // silently drop relevant results
  const results = await withTimeout(
    semanticFilter(question, candidates.slice(0, 20)),
    20_000,
    "semantic filter"
  ).catch(() => candidates);

  return { results, queriesUsed: queries };
}

// ---------------------------------------------------------------------------
// Read full body of a specific email — searches, then fetches full content
// ---------------------------------------------------------------------------
export async function readEmailBody(
  description: string
): Promise<{ found: false } | { found: true; from: string; subject: string; date: string; body: string; accountEmail: string }> {
  const accounts = await prisma.emailAccount.findMany();
  const queries = await buildQueryVariations(description).catch(() => [description]);

  // Search across accounts for matching message IDs (metadata only, fast)
  const allResults: SearchResult[] = [];
  for (const query of queries.slice(0, 2)) {
    const batchResults = await Promise.all(
      accounts.map((account) => searchAccount(account.email, query, 5).catch(() => [] as SearchResult[]))
    );
    for (const batch of batchResults) allResults.push(...batch);
  }

  if (allResults.length === 0) return { found: false };

  // Deduplicate and sort newest first
  const seen = new Set<string>();
  const candidates: SearchResult[] = [];
  for (const r of allResults) {
    if (!seen.has(r.messageId)) { seen.add(r.messageId); candidates.push(r); }
  }
  candidates.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());

  // Semantic filter to pick the best match
  const filtered = await semanticFilter(description, candidates.slice(0, 10)).catch(() => candidates);
  const best = filtered[0] ?? candidates[0];

  // Fetch full body
  const gmail = await getGmailClient(best.accountEmail);
  const full = await fetchMessage(gmail, best.messageId).catch(() => null);
  if (!full) return { found: false };

  const body = (full.bodyText || full.bodyHtml || "(no body)").slice(0, 4000);

  return {
    found: true,
    from: full.from,
    subject: full.subject,
    date: full.date,
    body,
    accountEmail: best.accountEmail,
  };
}
