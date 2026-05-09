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
 * ALL timezone operations use centralized date-utils.
 */

import { prisma, AppointmentStatus } from '@repo/database';
import type { TimeSlot, AvailabilityWindow } from './types.js';
import {
  getWeekdayInTz,
  parseDateTimeInTz,
  formatDateInTz,
  parseDateInTz,
} from '../../infra/date-utils.js';

export interface SlotGeneratorOptions {
  date: Date;                  // A Date representing the day (in business timezone context)
  timezone: string;            // Business timezone e.g. "Asia/Kolkata"
  googleEvents?: { start: Date; end: Date }[]; // External calendar events
}

/**
 * Generate all available slots for a specific date.
 */
export async function generateSlots(options: SlotGeneratorOptions): Promise<TimeSlot[]> {
  const { date, timezone, googleEvents = [] } = options;

  // 1. Check for exception day — use business date string for lookup
  const businessDateStr = formatDateInTz(date, timezone);
  const exceptionDayDate = parseDateInTz(businessDateStr, 'UTC'); // Exception days stored as UTC midnight
  
  const exceptionDay = await prisma.exceptionDay.findUnique({
    where: { date: exceptionDayDate },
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
    // Normal day — get rules for this weekday (using business timezone)
    const weekday = getWeekdayInTz(date, timezone);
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
    const slots = generateSlotsFromWindow(businessDateStr, window, timezone);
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
 * Uses parseDateTimeInTz for DST-safe timezone conversion.
 */
function generateSlotsFromWindow(
  businessDateStr: string,
  window: AvailabilityWindow,
  timezone: string,
): TimeSlot[] {
  const slots: TimeSlot[] = [];

  // Parse start/end times in business timezone → UTC
  const windowStart = parseDateTimeInTz(businessDateStr, window.startTime, timezone);
  const windowEnd = parseDateTimeInTz(businessDateStr, window.endTime, timezone);

  const slotMs = window.slotDurationMinutes * 60 * 1000;
  const bufferMs = window.bufferMinutes * 60 * 1000;
  const stepMs = slotMs + bufferMs;

  let cursor = windowStart.getTime();
  const endMs = windowEnd.getTime();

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

export { getWeekdayInTz };
