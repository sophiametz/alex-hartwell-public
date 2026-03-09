import ical from "node-ical";
import type { CalEvent } from "./google";

/** Fetch and parse an ICS feed (e.g. work Outlook calendar). */
export async function getIcsCalendarEvents(
  url: string,
  from: Date,
  to: Date
): Promise<CalEvent[]> {
  try {
    // node-ical's built-in fromURL doesn't send headers Microsoft accepts.
    // Fetch manually then parse the text.
    const res = await fetch(url, {
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; calendar-reader/1.0)",
        "Accept": "text/calendar, */*",
      },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} fetching ICS feed`);
    const text = await res.text();
    const raw = await ical.async.parseICS(text);
    const results: CalEvent[] = [];

    for (const component of Object.values(raw)) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const event = component as any;
      if (event.type !== "VEVENT") continue;
      if (event.status === "CANCELLED") continue;

      const start: Date = event.start instanceof Date ? event.start : new Date(event.start);
      const end: Date = event.end instanceof Date ? event.end : new Date(event.end ?? event.start);

      // Skip events outside our window
      if (start >= to || end <= from) continue;

      const allDay = event.datetype === "date";

      const summary: string =
        typeof event.summary === "string"
          ? event.summary
          : (event.summary as { val?: string })?.val ?? "";

      results.push({
        id: (event.uid as string) ?? String(start.getTime()),
        summary,
        start,
        end,
        allDay,
      });
    }

    return results;
  } catch (err) {
    // Microsoft blocks Railway's cloud IP — work events covered via Google Calendar instead
    console.warn("[calendar/ics] ICS feed unavailable (expected if work calendar is in Google Calendar):", (err as Error).message);
    return [];
  }
}
