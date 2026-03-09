import { google } from "googleapis";
import { getOAuthClient } from "../email/gmail";

/** Create a calendar event on the account's primary calendar. */
export async function createCalendarEvent(
  accountEmail: string,
  title: string,
  start: Date,
  end: Date,
  attendeeEmail?: string
): Promise<string> {
  const auth = await getOAuthClient(accountEmail);
  const calendar = google.calendar({ version: "v3", auth });
  const res = await calendar.events.insert({
    calendarId: "primary",
    requestBody: {
      summary: title,
      start: { dateTime: start.toISOString(), timeZone: "UTC" },
      end:   { dateTime: end.toISOString(),   timeZone: "UTC" },
      attendees: attendeeEmail ? [{ email: attendeeEmail }] : [],
    },
  });
  return res.data.id ?? "";
}

export interface CalEvent {
  id: string;
  summary: string;
  start: Date;
  end: Date;
  allDay: boolean;
}

/** Fetch all calendar events for an account within a date range (all calendars). */
export async function getGoogleCalendarEvents(
  accountEmail: string,
  from: Date,
  to: Date
): Promise<CalEvent[]> {
  const auth = await getOAuthClient(accountEmail);
  const calendar = google.calendar({ version: "v3", auth });

  // List all calendars this account can see (includes accepted shared calendars)
  const calListRes = await calendar.calendarList.list({ minAccessRole: "reader" });
  const calendarIds = (calListRes.data.items ?? [])
    .filter((c) => {
      // Skip auto-generated calendars that don't represent real commitments
      const summary = (c.summary ?? "").toLowerCase();
      return !summary.includes("birthday") && !summary.includes("holiday");
    })
    .map((c) => c.id!)
    .filter(Boolean);

  if (calendarIds.length === 0) calendarIds.push("primary");

  const allEvents: CalEvent[] = [];

  for (const calendarId of calendarIds) {
    const res = await calendar.events.list({
      calendarId,
      timeMin: from.toISOString(),
      timeMax: to.toISOString(),
      singleEvents: true, // expand recurring events
      orderBy: "startTime",
      maxResults: 250,
    }).catch((err) => {
      console.warn(`[calendar/google] Failed to fetch calendar ${calendarId} for ${accountEmail}:`, err.message);
      return { data: { items: [] } };
    });

    for (const event of res.data.items ?? []) {
      if (event.status === "cancelled") continue;
      const allDay = !event.start?.dateTime;
      allEvents.push({
        id: event.id ?? "",
        summary: event.summary ?? "",
        start: allDay
          ? new Date(event.start?.date ?? "")
          : new Date(event.start?.dateTime ?? ""),
        end: allDay
          ? new Date(event.end?.date ?? "")
          : new Date(event.end?.dateTime ?? ""),
        allDay,
      });
    }
  }

  return allEvents;
}
