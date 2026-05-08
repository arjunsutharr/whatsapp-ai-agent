/**
 * Dynamic slot generator.
 * Generates available time slots for a given date based on:
 * - AvailabilityRules (multiple per weekday supported)
 * - ExceptionDays (holidays/overrides)
 * - Existing appointments
 * - Blocked slots
 * - Google Calendar events (if connected)
 *
 * NO pre-generation. All slots computed on-the-fly.
 */

import { prisma, AppointmentStatus } from '@repo/database';
import type { TimeSlot, AvailabilityWindow } from './types.js';

export interface SlotGeneratorOptions {
  date: Date;                  // The date in business timezone (date only, no time)
  timezone: string;            // Business timezone e.g. "Asia/Kolkata"
  googleEvents?: { start: Date; end: Date }[]; // External calendar events
}

/**
 * Generate all available slots for a specific date.
 */
export async function generateSlots(options: SlotGeneratorOptions): Promise<TimeSlot[]> {
  const { date, timezone, googleEvents = [] } = options;

  // 1. Check for exception day
  const dateOnly = new Date(date);
  dateOnly.setHours(0, 0, 0, 0);

  const exceptionDay = await prisma.exceptionDay.findUnique({
    where: { date: dateOnly },
  });

  if (exceptionDay && !exceptionDay.isAvailable) {
    return []; // Closed day (holiday etc.)
  }

  // 2. Get availability windows
  let windows: AvailabilityWindow[];

  if (exceptionDay && exceptionDay.isAvailable && exceptionDay.startTime && exceptionDay.endTime) {
    // Exception day with custom hours
    windows = [{
      startTime: exceptionDay.startTime,
      endTime: exceptionDay.endTime,
      slotDurationMinutes: exceptionDay.slotDurationMinutes || 30,
      bufferMinutes: exceptionDay.bufferMinutes || 0,
    }];
  } else {
    // Normal day — get rules for this weekday
    const weekday = getWeekdayInTimezone(date, timezone);
    const rules = await prisma.availabilityRule.findMany({
      where: { weekday, isEnabled: true },
      orderBy: { startTime: 'asc' },
    });

    if (rules.length === 0) return [];

    windows = rules.map(r => ({
      startTime: r.startTime,
      endTime: r.endTime,
      slotDurationMinutes: r.slotDurationMinutes,
      bufferMinutes: r.bufferMinutes,
    }));
  }

  // 3. Generate raw slots from windows
  const rawSlots: TimeSlot[] = [];
  for (const window of windows) {
    const slots = generateSlotsFromWindow(date, window, timezone);
    rawSlots.push(...slots);
  }

  if (rawSlots.length === 0) return [];

  // 4. Get blockers for the date range
  const dayStartUtc = rawSlots[0].start;
  const dayEndUtc = rawSlots[rawSlots.length - 1].end;

  const [appointments, blockedSlots] = await Promise.all([
    prisma.appointment.findMany({
      where: {
        startTimeUtc: { lt: dayEndUtc },
        endTimeUtc: { gt: dayStartUtc },
        status: { in: [AppointmentStatus.PENDING, AppointmentStatus.CONFIRMED] },
      },
      select: { startTimeUtc: true, endTimeUtc: true },
    }),
    prisma.blockedSlot.findMany({
      where: {
        startTimeUtc: { lt: dayEndUtc },
        endTimeUtc: { gt: dayStartUtc },
      },
      select: { startTimeUtc: true, endTimeUtc: true },
    }),
  ]);

  // 5. Combine all blockers
  const blockers: { start: Date; end: Date }[] = [
    ...appointments.map(a => ({ start: a.startTimeUtc, end: a.endTimeUtc })),
    ...blockedSlots.map(b => ({ start: b.startTimeUtc, end: b.endTimeUtc })),
    ...googleEvents,
  ];

  // 6. Mark availability
  return rawSlots.map(slot => ({
    ...slot,
    available: !hasOverlap(slot.start, slot.end, blockers),
  }));
}

/**
 * Generate time slots from a single availability window.
 */
function generateSlotsFromWindow(
  date: Date,
  window: AvailabilityWindow,
  timezone: string,
): TimeSlot[] {
  const slots: TimeSlot[] = [];

  const [startHour, startMin] = window.startTime.split(':').map(Number);
  const [endHour, endMin] = window.endTime.split(':').map(Number);

  // Create start/end in business timezone then convert to UTC
  const windowStartLocal = setTimeInTimezone(date, startHour, startMin, timezone);
  const windowEndLocal = setTimeInTimezone(date, endHour, endMin, timezone);

  const slotMs = window.slotDurationMinutes * 60 * 1000;
  const bufferMs = window.bufferMinutes * 60 * 1000;
  const stepMs = slotMs + bufferMs;

  let cursor = windowStartLocal.getTime();
  const endMs = windowEndLocal.getTime();

  while (cursor + slotMs <= endMs) {
    slots.push({
      start: new Date(cursor),
      end: new Date(cursor + slotMs),
      available: true,
    });
    cursor += stepMs;
  }

  return slots;
}

/**
 * Check if a time range overlaps with any blocker.
 */
function hasOverlap(start: Date, end: Date, blockers: { start: Date; end: Date }[]): boolean {
  return blockers.some(b => start < b.end && end > b.start);
}

/**
 * Get the weekday number (0-6) for a date in a specific timezone.
 */
function getWeekdayInTimezone(date: Date, timezone: string): number {
  const formatter = new Intl.DateTimeFormat('en-US', {
    weekday: 'short',
    timeZone: timezone,
  });
  const parts = formatter.formatToParts(date);
  const weekdayStr = parts.find(p => p.type === 'weekday')?.value || '';

  const map: Record<string, number> = {
    Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6,
  };
  return map[weekdayStr] ?? date.getDay();
}

/**
 * Set a specific time on a date in a timezone, returning UTC Date.
 */
function setTimeInTimezone(date: Date, hour: number, minute: number, timezone: string): Date {
  // Format the date part in the target timezone
  const dateFormatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const dateStr = dateFormatter.format(date); // YYYY-MM-DD

  // Build an ISO string in that timezone and parse
  const pad = (n: number) => n.toString().padStart(2, '0');
  const localStr = `${dateStr}T${pad(hour)}:${pad(minute)}:00`;

  // Get timezone offset
  const tempDate = new Date(localStr + 'Z'); // Treat as UTC temporarily
  const utcFormatter = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  const utcParts = utcFormatter.formatToParts(tempDate);
  const tzHour = parseInt(utcParts.find(p => p.type === 'hour')?.value || '0');
  const tzMin = parseInt(utcParts.find(p => p.type === 'minute')?.value || '0');

  // Calculate offset
  const utcMinutes = tempDate.getUTCHours() * 60 + tempDate.getUTCMinutes();
  const tzMinutes = tzHour * 60 + tzMin;
  let offsetMs = (tzMinutes - utcMinutes) * 60 * 1000;

  // Handle day boundary
  if (offsetMs > 12 * 60 * 60 * 1000) offsetMs -= 24 * 60 * 60 * 1000;
  if (offsetMs < -12 * 60 * 60 * 1000) offsetMs += 24 * 60 * 60 * 1000;

  return new Date(tempDate.getTime() - offsetMs);
}

export { setTimeInTimezone, getWeekdayInTimezone };
