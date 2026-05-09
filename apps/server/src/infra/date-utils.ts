/**
 * Centralized Date/Timezone Utilities.
 *
 * ALL date/timezone logic MUST go through this module.
 * 
 * Rules:
 * - Never use `setHours(0,0,0,0)` outside this module
 * - Never use `getDay()`, `getMonth()`, `getDate()` outside this module
 * - Never use `toISOString().split('T')[0]` — use `formatDateInTz()`
 * - Never use `new Date('YYYY-MM-DD')` — use `parseDateInTz()`
 * 
 * Concepts:
 * - Instant: a point in time (UTC Date)
 * - BusinessDate: a calendar date in a business timezone (YYYY-MM-DD string)
 * - WallClock: a time-of-day in a timezone (HH:MM string)
 */

import { DateTime } from 'luxon';
import { prisma } from '@repo/database';

const DEFAULT_TIMEZONE = 'Asia/Kolkata';
let _cachedTimezone: string | null = null;
let _tzCacheExpiry = 0;

/**
 * Get the business timezone from settings.
 * Caches for 5 minutes to avoid repeated DB calls.
 */
export async function getBusinessTimezone(): Promise<string> {
  const now = Date.now();
  if (_cachedTimezone && now < _tzCacheExpiry) return _cachedTimezone;
  try {
    const settings = await prisma.bookingSettings.findUnique({ where: { id: 'default' } });
    _cachedTimezone = settings?.businessTimezone || DEFAULT_TIMEZONE;
    _tzCacheExpiry = now + 5 * 60 * 1000; // 5 min cache
    return _cachedTimezone;
  } catch {
    return _cachedTimezone || DEFAULT_TIMEZONE;
  }
}

// ============================
// Types
// ============================

/** A date string in YYYY-MM-DD format, always in business timezone context */
export type BusinessDate = string & { __brand: 'BusinessDate' };

/** Day parts in a specific timezone */
export interface DayParts {
  year: number;
  month: number;   // 1-12
  day: number;      // 1-31
  weekday: number;  // 1=Monday ... 7=Sunday (ISO)
  weekdayJS: number; // 0=Sunday ... 6=Saturday (JS convention)
  dayName: string;  // "Monday", "Tuesday", etc.
}

// ============================
// UTC Instant Helpers
// ============================

/** Get UTC midnight for today. Use for analytics/token tracking. */
export function utcMidnight(date: Date = new Date()): Date {
  const d = new Date(date);
  d.setUTCHours(0, 0, 0, 0);
  return d;
}

/** Get current instant as UTC Date */
export function nowUtc(): Date {
  return new Date();
}

// ============================
// Business Timezone Helpers
// ============================

/**
 * Get start of "today" in a business timezone, returned as UTC Date.
 * e.g., for Asia/Kolkata at 2AM IST → returns previous day 18:30 UTC
 */
export function startOfDayInTz(timezone: string, refDate: Date = new Date()): Date {
  const dt = DateTime.fromJSDate(refDate, { zone: timezone }).startOf('day');
  return dt.toJSDate();
}

/**
 * Get end of "today" in a business timezone, returned as UTC Date.
 */
export function endOfDayInTz(timezone: string, refDate: Date = new Date()): Date {
  const dt = DateTime.fromJSDate(refDate, { zone: timezone }).endOf('day');
  return dt.toJSDate();
}

/**
 * Format a UTC Date as a BusinessDate string (YYYY-MM-DD) in the given timezone.
 * This is the ONLY way to convert a Date to a date string.
 */
export function formatDateInTz(date: Date, timezone: string): BusinessDate {
  const dt = DateTime.fromJSDate(date, { zone: timezone });
  return dt.toFormat('yyyy-MM-dd') as BusinessDate;
}

/**
 * Parse a BusinessDate string (YYYY-MM-DD) as midnight in the given timezone,
 * returned as a UTC Date. This is the ONLY way to reconstruct a Date from a date string.
 */
export function parseDateInTz(dateStr: string, timezone: string): Date {
  const dt = DateTime.fromISO(dateStr, { zone: timezone });
  if (!dt.isValid) {
    throw new Error(`Invalid date string: ${dateStr}`);
  }
  return dt.toJSDate();
}

/**
 * Parse a date + time in a business timezone, returned as UTC Date.
 * e.g., parseDateTimeInTz('2026-05-09', '10:00', 'Asia/Kolkata')
 */
export function parseDateTimeInTz(dateStr: string, timeStr: string, timezone: string): Date {
  const dt = DateTime.fromISO(`${dateStr}T${timeStr}`, { zone: timezone });
  if (!dt.isValid) {
    throw new Error(`Invalid date/time: ${dateStr}T${timeStr}`);
  }
  return dt.toJSDate();
}

/**
 * Get day parts for a Date in a specific timezone.
 * Use instead of getDay(), getMonth(), getDate().
 */
export function getDayPartsInTz(date: Date, timezone: string): DayParts {
  const dt = DateTime.fromJSDate(date, { zone: timezone });
  const dayNames = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  return {
    year: dt.year,
    month: dt.month,    // 1-12
    day: dt.day,        // 1-31
    weekday: dt.weekday, // 1=Mon, 7=Sun (ISO)
    weekdayJS: dt.weekday % 7, // 0=Sun, 1=Mon ... 6=Sat
    dayName: dayNames[dt.weekday - 1],
  };
}

/**
 * Get the JS-convention weekday (0=Sun..6=Sat) for a Date in a timezone.
 */
export function getWeekdayInTz(date: Date, timezone: string): number {
  const dt = DateTime.fromJSDate(date, { zone: timezone });
  return dt.weekday % 7; // Luxon: 1=Mon..7=Sun → JS: 0=Sun..6=Sat
}

/**
 * Add days to a date, respecting timezone (DST-safe).
 */
export function addDaysInTz(date: Date, days: number, timezone: string): Date {
  const dt = DateTime.fromJSDate(date, { zone: timezone }).plus({ days });
  return dt.toJSDate();
}

/**
 * Get "tomorrow" in a business timezone, as start of day UTC Date.
 */
export function tomorrowInTz(timezone: string): Date {
  const dt = DateTime.now().setZone(timezone).plus({ days: 1 }).startOf('day');
  return dt.toJSDate();
}

/**
 * Get a date N days from now in a business timezone, as start of day UTC Date.
 */
export function daysFromNowInTz(days: number, timezone: string): Date {
  const dt = DateTime.now().setZone(timezone).plus({ days }).startOf('day');
  return dt.toJSDate();
}

/**
 * Check if a date is in the past (compared to business timezone "today").
 */
export function isDateInPast(date: Date, timezone: string): boolean {
  const todayStart = startOfDayInTz(timezone);
  return date.getTime() < todayStart.getTime();
}

/**
 * Set a specific wall-clock time on a date in a timezone, returning UTC Date.
 * DST-safe via Luxon.
 */
export function setTimeInTz(date: Date, hour: number, minute: number, timezone: string): Date {
  const dt = DateTime.fromJSDate(date, { zone: timezone })
    .set({ hour, minute, second: 0, millisecond: 0 });
  return dt.toJSDate();
}

/**
 * Format a Date as a display time string in a timezone.
 * e.g., "10:30 am"
 */
export function formatTimeInTz(date: Date, timezone: string): string {
  return DateTime.fromJSDate(date, { zone: timezone })
    .toFormat('hh:mm a')
    .toLowerCase();
}

/**
 * Format a Date as a display date string in a timezone.
 * e.g., "Saturday, 9 May 2026"
 */
export function formatDisplayDateInTz(date: Date, timezone: string): string {
  return DateTime.fromJSDate(date, { zone: timezone })
    .toFormat('EEEE, d MMMM yyyy');
}

/**
 * Get a business day range (start of day → end of day) in UTC.
 * Useful for analytics, dashboard queries, etc.
 */
export function getBusinessDayRange(timezone: string, refDate: Date = new Date()): { start: Date; end: Date } {
  return {
    start: startOfDayInTz(timezone, refDate),
    end: endOfDayInTz(timezone, refDate),
  };
}

/**
 * Get the next occurrence of a weekday in a timezone.
 * weekdayJS: 0=Sun..6=Sat
 */
export function getNextWeekdayInTz(fromDate: Date, targetWeekdayJS: number, timezone: string): Date {
  const dt = DateTime.fromJSDate(fromDate, { zone: timezone }).startOf('day');
  const currentWeekdayJS = dt.weekday % 7;
  let daysAhead = targetWeekdayJS - currentWeekdayJS;
  if (daysAhead <= 0) daysAhead += 7;
  return dt.plus({ days: daysAhead }).toJSDate();
}

/**
 * Parse wall-clock time parts from a Date in a timezone.
 * Returns { hour: 0-23, minute: 0-59 }
 */
export function getTimePartsInTz(date: Date, timezone: string): { hour: number; minute: number } {
  const dt = DateTime.fromJSDate(date, { zone: timezone });
  return { hour: dt.hour, minute: dt.minute };
}

/**
 * Calculate milliseconds until the next occurrence of a specific time in a timezone.
 * E.g., msUntilNextTime(0, 0, 'Asia/Kolkata') → ms until next 12:00 AM IST.
 */
export function msUntilNextTime(hour: number, minute: number, timezone: string): number {
  const now = DateTime.now().setZone(timezone);
  let target = now.set({ hour, minute, second: 0, millisecond: 0 });
  if (target <= now) target = target.plus({ days: 1 });
  return target.toMillis() - now.toMillis();
}
