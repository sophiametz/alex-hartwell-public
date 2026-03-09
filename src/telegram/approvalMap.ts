/**
 * Maps Telegram message IDs to action IDs so that when the user replies to a
 * specific approval message we can identify the right action without guessing.
 *
 * In-memory map is the fast path; DB is the source of truth so lookups survive
 * server restarts (Railway redeploys previously wiped the map, causing approvals
 * to hit the wrong action).
 */

import { prisma } from "../db/client";

const map = new Map<number, string>(); // telegramMessageId → actionId

export function registerApproval(telegramMessageId: number, actionId: string): void {
  map.set(telegramMessageId, actionId);
  // Keep the last 200 entries to avoid unbounded growth
  if (map.size > 200) {
    const firstKey = map.keys().next().value;
    if (firstKey !== undefined) map.delete(firstKey);
  }
  // Persist to DB — fire-and-forget, restart-resilient
  prisma.action
    .update({ where: { id: actionId }, data: { telegramMessageId } })
    .catch((err) => console.warn("[approvalMap] DB persist failed:", (err as Error).message));
}

export async function lookupApproval(telegramMessageId: number): Promise<string | undefined> {
  // Fast path: in-memory (works as long as process hasn't restarted)
  const fromMap = map.get(telegramMessageId);
  if (fromMap) return fromMap;

  // Fallback: DB lookup — survives Railway redeploys.
  // No status filter: we want to find the action regardless of whether it's
  // already been processed so the handler can report "already sent" rather than
  // "Multiple pending approvals".
  const action = await prisma.action
    .findFirst({
      where: { telegramMessageId },
      orderBy: { createdAt: "desc" },
      select: { id: true, status: true },
    })
    .catch(() => null);

  if (action?.id) {
    // Only cache actionable statuses to keep the map useful
    if (action.status === "pending" || action.status === "pending_meeting_type") {
      map.set(telegramMessageId, action.id);
    }
    return action.id;
  }
  return undefined;
}
