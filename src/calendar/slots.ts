export type MeetingType = "coffee" | "drink" | "call";

export interface BusyPeriod {
  start: Date;
  end: Date;
}

// ---------------------------------------------------------------------------
// Scheduling rules
// ---------------------------------------------------------------------------
// Working hours: 08:30–18:00 GMT, Mon–Fri
// Avoid 12:00–13:00 (lunch)
// In-person (coffee/drink): 45-min buffer on each side
// Coffee: 60 min  |  Drink: 60 min  |  Call: 30 min
// Preferred coffee/call slots: morning > early afternoon
// Drink: evening slots starting 18:00
// ---------------------------------------------------------------------------

const WORK_START = { h: 8,  m: 30 };
const WORK_END   = { h: 18, m: 0  };
const LUNCH_START = { h: 12, m: 0 };
const LUNCH_END   = { h: 13, m: 0 };
const IN_PERSON_BUFFER_MIN = 45;

const DURATION: Record<MeetingType, number> = {
  coffee: 60,
  drink:  60,
  call:   30,
};

function addMinutes(d: Date, min: number): Date {
  return new Date(d.getTime() + min * 60_000);
}

function isWeekday(d: Date): boolean {
  const day = d.getUTCDay();
  return day >= 1 && day <= 5;
}

function overlaps(aStart: Date, aEnd: Date, bStart: Date, bEnd: Date): boolean {
  return aStart < bEnd && aEnd > bStart;
}

function isFree(
  slotStart: Date,
  slotEnd: Date,
  bufferMin: number,
  busyPeriods: BusyPeriod[]
): boolean {
  const checkStart = addMinutes(slotStart, -bufferMin);
  const checkEnd   = addMinutes(slotEnd,    bufferMin);
  return !busyPeriods.some((b) => overlaps(checkStart, checkEnd, b.start, b.end));
}

/** Candidate start times (UTC hours/minutes) in preference order for each type. */
function candidateHoursMinutes(type: MeetingType): [number, number][] {
  if (type === "drink") return [[17, 0], [17, 30], [18, 0], [18, 30], [19, 0]];

  if (type === "coffee") {
    // Morning first, then early afternoon; skip mid-day 13:00–14:00
    return [
      [9, 0], [9, 30], [10, 0], [10, 30], [11, 0],
      [14, 0], [14, 30], [15, 0], [15, 30],
      [16, 0], [16, 30],
    ];
  }

  // call: all 30-min slots in working hours, morning first
  const slots: [number, number][] = [];
  for (let h = WORK_START.h; h < WORK_END.h; h++) {
    for (const m of [0, 30]) {
      if (h === WORK_START.h && m < WORK_START.m) continue;
      slots.push([h, m]);
    }
  }
  // Re-order: prefer morning (08:30-12), then afternoon (13-18)
  const morning   = slots.filter(([h]) => h < 12);
  const afternoon = slots.filter(([h]) => h >= 13);
  return [...morning, ...afternoon];
}

function candidateSlotsForDay(day: Date, type: MeetingType): { start: Date; end: Date }[] {
  if (!isWeekday(day)) return [];

  const duration = DURATION[type];
  const base = new Date(day);
  base.setUTCHours(0, 0, 0, 0);

  return candidateHoursMinutes(type)
    .map(([h, m]) => {
      const start = new Date(base);
      start.setUTCHours(h, m, 0, 0);
      return { start, end: addMinutes(start, duration) };
    })
    .filter(({ start, end }) => {
      // Must finish by end of working day (drinks at 19:30 → ends 20:30 is fine)
      const maxEnd = type === "drink" ? 20 * 60 + 30 : WORK_END.h * 60 + WORK_END.m;
      const endMin = end.getUTCHours() * 60 + end.getUTCMinutes();
      if (endMin > maxEnd) return false;

      // Must not span lunch for coffee/call
      if (type !== "drink") {
        const lStart = new Date(base); lStart.setUTCHours(LUNCH_START.h, LUNCH_START.m, 0, 0);
        const lEnd   = new Date(base); lEnd.setUTCHours(LUNCH_END.h,     LUNCH_END.m,   0, 0);
        if (overlaps(start, end, lStart, lEnd)) return false;
      }
      return true;
    });
}

export function formatSlotGMT(start: Date): string {
  const DAYS   = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun",
                  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const pad = (n: number) => n.toString().padStart(2, "0");
  return (
    `${DAYS[start.getUTCDay()]} ${start.getUTCDate()} ${MONTHS[start.getUTCMonth()]}, ` +
    `${pad(start.getUTCHours())}:${pad(start.getUTCMinutes())} GMT`
  );
}

export interface FindSlotsOptions {
  count?: number;
  daysAhead?: number;
  /** Allow weekend days — set to true when the contact specifically requested one */
  allowWeekends?: boolean;
  /** Earliest date to consider — use when the contact asked for "next week" etc. */
  notBefore?: Date;
}

/** Find the next `count` free slots for the given meeting type. */
export function findAvailableSlots(
  busyPeriods: BusyPeriod[],
  type: MeetingType,
  options: FindSlotsOptions = {}
): string[] {
  const { count = 3, daysAhead = 14, allowWeekends = false, notBefore } = options;
  // Drinks are after-work — only need 15 min to wrap up and leave; calls need no buffer
  const bufferMin = type === "call" ? 0 : type === "drink" ? 15 : IN_PERSON_BUFFER_MIN;
  const found: string[] = [];

  // Default: start from tomorrow. If notBefore is set and is later, use that instead.
  const tomorrow = new Date();
  tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
  tomorrow.setUTCHours(0, 0, 0, 0);

  const startDate = notBefore && notBefore > tomorrow ? new Date(notBefore) : tomorrow;
  startDate.setUTCHours(0, 0, 0, 0);

  // Extend daysAhead if notBefore pushes the start further into the future
  const effectiveDaysAhead = notBefore && notBefore > tomorrow
    ? daysAhead + Math.ceil((notBefore.getTime() - tomorrow.getTime()) / 86_400_000)
    : daysAhead;

  for (let offset = 0; offset < effectiveDaysAhead && found.length < count; offset++) {
    const day = new Date(startDate);
    day.setUTCDate(day.getUTCDate() + offset);

    if (!allowWeekends && !isWeekday(day)) continue;

    for (const { start, end } of candidateSlotsForDay(day, type)) {
      if (found.length >= count) break;
      if (isFree(start, end, bufferMin, busyPeriods)) {
        found.push(formatSlotGMT(start));
      }
    }
  }

  return found;
}
