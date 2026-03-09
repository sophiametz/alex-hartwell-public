import { prisma } from "../db/client";
import { getGoogleCalendarEvents } from "./google";
import { getIcsCalendarEvents } from "./ics";
import { findAvailableSlots, type MeetingType, type BusyPeriod } from "./slots";
import { config } from "../config";

/**
 * Fetch busy periods from all calendars (Google + work ICS) and
 * return formatted slot strings for the requested meeting type.
 */
export async function getAvailableSlots(
  type: MeetingType,
  count = 3,
  allowWeekends = false,
  notBefore?: Date
): Promise<string[]> {
  const now = new Date();
  // Look 3 weeks ahead for drinks (fewer evening slots per day); 2 weeks for everything else
  const daysAhead = type === "drink" ? 21 : 14;
  const twoWeeksAhead = new Date(now.getTime() + daysAhead * 24 * 60 * 60 * 1000);

  // Get accounts with personal calendars (skip EA accounts)
  const accounts = await prisma.emailAccount.findMany({
    where: { NOT: { type: "ea" } },
  });

  const calendarFetches: Promise<import("./google").CalEvent[]>[] = [
    ...accounts.map((a) =>
      getGoogleCalendarEvents(a.email, now, twoWeeksAhead).catch((err) => {
        console.warn(`[calendar] Failed to fetch Google Calendar for ${a.email}:`, err.message);
        return [] as import("./google").CalEvent[];
      })
    ),
    ...(config.WORK_CALENDAR_URL
      ? [getIcsCalendarEvents(config.WORK_CALENDAR_URL, now, twoWeeksAhead)]
      : []),
  ];

  const results = await Promise.allSettled(calendarFetches);

  const allEvents: import("./google").CalEvent[] = [];
  for (let i = 0; i < results.length; i++) {
    const r = results[i];
    const label = i < accounts.length ? accounts[i].email : "work calendar";
    if (r.status === "fulfilled") {
      console.log(`[calendar] ${label}: ${r.value.length} events`);
      allEvents.push(...r.value);
    } else {
      console.error(`[calendar] ${label}: fetch failed —`, r.reason);
    }
  }

  // Log all fetched events so we can diagnose missed busy periods
  console.log(`[calendar] All fetched events:`);
  for (const e of allEvents) {
    console.log(`  ${e.allDay ? "[all-day]" : `${e.start.toISOString()} – ${e.end.toISOString()}`} ${e.summary}`);
  }

  const busyPeriods: BusyPeriod[] = [];

  for (const event of allEvents) {
    if (event.allDay) {
      // All-day events block work hours only — evenings stay free for drinks.
      // event.end from Google/iCal is the exclusive next day, so subtract 1 day
      // then set to 17:00 to leave the evening open.
      const blockStart = new Date(event.start);
      blockStart.setUTCHours(0, 0, 0, 0);
      const blockEnd = new Date(event.end ?? event.start);
      blockEnd.setUTCDate(blockEnd.getUTCDate() - 1); // exclusive end → inclusive last day
      blockEnd.setUTCHours(17, 0, 0, 0);
      if (blockEnd < blockStart) blockEnd.setTime(blockStart.getTime() + 17 * 3600_000);
      busyPeriods.push({ start: blockStart, end: blockEnd });
    } else {
      busyPeriods.push({ start: event.start, end: event.end });
    }
  }

  console.log(
    `[calendar] ${allEvents.length} total events → finding ${count} ${type} slots`
  );

  if (allowWeekends) {
    console.log("[calendar] Weekend slots enabled");
  }

  return findAvailableSlots(busyPeriods, type, { count, allowWeekends, daysAhead, notBefore });
}

export type { MeetingType };
