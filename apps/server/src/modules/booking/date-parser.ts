/**
 * Deterministic natural-language date parser.
 * Resolves relative date expressions like "tomorrow", "next Monday", "after lunch"
 * into concrete Date objects. No AI involved.
 *
 * ALL dates are resolved relative to the business timezone.
 */

import {
  startOfDayInTz,
  addDaysInTz,
  getNextWeekdayInTz,
  getDayPartsInTz,
  parseDateInTz,
  type BusinessDate,
} from '../../infra/date-utils.js';

const WEEKDAY_MAP: Record<string, number> = {
  sunday: 0, sun: 0,
  monday: 1, mon: 1,
  tuesday: 2, tue: 2, tues: 2,
  wednesday: 3, wed: 3,
  thursday: 4, thu: 4, thur: 4, thurs: 4,
  friday: 5, fri: 5,
  saturday: 6, sat: 6,
  // Hindi/Hinglish
  ravivaar: 0, ravivar: 0,
  somvaar: 1, somvar: 1,
  mangalvaar: 2, mangalvar: 2,
  budhvaar: 3, budhvar: 3,
  guruvaar: 4, guruvar: 4,
  shukravaar: 5, shukravar: 5,
  shanivaar: 6, shanivar: 6,
};

const TIME_PERIOD_MAP: Record<string, { hour: number; minute: number }> = {
  morning: { hour: 10, minute: 0 },
  subah: { hour: 10, minute: 0 },
  afternoon: { hour: 14, minute: 0 },
  dopahar: { hour: 14, minute: 0 },
  evening: { hour: 17, minute: 0 },
  shaam: { hour: 17, minute: 0 },
  'after lunch': { hour: 14, minute: 0 },
  'lunch ke baad': { hour: 14, minute: 0 },
};

const MONTH_MAP: Record<string, number> = {
  jan: 1, january: 1,
  feb: 2, february: 2,
  mar: 3, march: 3,
  apr: 4, april: 4,
  may: 5,
  jun: 6, june: 6,
  jul: 7, july: 7,
  aug: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  oct: 10, october: 10,
  nov: 11, november: 11,
  dec: 12, december: 12,
};

/**
 * Strip conversational filler from input before parsing.
 */
function stripConversationalPrefix(text: string): string {
  return text
    .replace(/^(how about|what about|let'?s do|let'?s try|maybe|i want|i'd like|i would like|can we do|can i do|what about|ok |okay )/i, '')
    .replace(/\?$/, '')
    .trim();
}

/**
 * Strip ordinal suffixes: 1st → 1, 2nd → 2, 3rd → 3, 13th → 13
 */
function stripOrdinal(text: string): string {
  return text.replace(/(\d+)(st|nd|rd|th)/gi, '$1');
}

export interface ParsedDate {
  date: Date | null;
  timePreference?: { hour: number; minute: number };
  confidence: 'exact' | 'inferred' | 'none';
  raw: string;
}

/**
 * Parse a natural language date reference into a concrete date.
 * All dates are resolved in the business timezone context.
 *
 * @param input - User text to parse
 * @param timezone - Business timezone (e.g., 'Asia/Kolkata')
 * @param referenceDate - Reference "now" (defaults to current time)
 */
export function parseNaturalDate(
  input: string,
  timezone: string = 'Asia/Kolkata',
  referenceDate: Date = new Date(),
): ParsedDate {
  const cleaned = stripConversationalPrefix(input);
  const text = stripOrdinal(cleaned).toLowerCase().trim();
  const result: ParsedDate = { date: null, confidence: 'none', raw: input };

  // 1. Exact date: YYYY-MM-DD or DD/MM/YYYY or DD-MM-YYYY
  const isoMatch = text.match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (isoMatch) {
    const year = parseInt(isoMatch[1]);
    const month = parseInt(isoMatch[2]);
    const day = parseInt(isoMatch[3]);
    try {
      const padM = month.toString().padStart(2, '0');
      const padD = day.toString().padStart(2, '0');
      const d = parseDateInTz(`${year}-${padM}-${padD}`, timezone);
      result.date = d;
      result.confidence = 'exact';
    } catch { /* invalid date */ }
  }

  const dmyMatch = !result.date && text.match(/(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})/);
  if (dmyMatch) {
    const day = parseInt(dmyMatch[1]);
    const month = parseInt(dmyMatch[2]);
    const year = parseInt(dmyMatch[3]);
    try {
      const padM = month.toString().padStart(2, '0');
      const padD = day.toString().padStart(2, '0');
      const d = parseDateInTz(`${year}-${padM}-${padD}`, timezone);
      result.date = d;
      result.confidence = 'exact';
    } catch { /* invalid date */ }
  }

  // 2.5 Short date: DD/MM (no year — assume current year)
  if (!result.date) {
    const shortMatch = text.match(/^(\d{1,2})[\/\-](\d{1,2})$/);
    if (shortMatch) {
      const day = parseInt(shortMatch[1]);
      const month = parseInt(shortMatch[2]);
      const parts = getDayPartsInTz(referenceDate, timezone);
      try {
        const padM = month.toString().padStart(2, '0');
        const padD = day.toString().padStart(2, '0');
        const d = parseDateInTz(`${parts.year}-${padM}-${padD}`, timezone);
        result.date = d;
        result.confidence = 'exact';
      } catch { /* invalid date */ }
    }
  }

  // 2.6 Day + Month name: "13 May", "13 may 2026", "May 13", "may 13 2026"
  if (!result.date) {
    // "13 May" or "13 May 2026"
    const dayMonthMatch = text.match(/\b(\d{1,2})\s+(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)(?:\s+(\d{4}))?\b/);
    if (dayMonthMatch) {
      const day = parseInt(dayMonthMatch[1]);
      const monthStr = dayMonthMatch[2];
      const month = MONTH_MAP[monthStr];
      if (month) {
        const parts = getDayPartsInTz(referenceDate, timezone);
        const year = dayMonthMatch[3] ? parseInt(dayMonthMatch[3]) : parts.year;
        try {
          const padM = month.toString().padStart(2, '0');
          const padD = day.toString().padStart(2, '0');
          const d = parseDateInTz(`${year}-${padM}-${padD}`, timezone);
          result.date = d;
          result.confidence = 'exact';
        } catch { /* invalid date */ }
      }
    }

    // "May 13" or "May 13 2026"
    if (!result.date) {
      const monthDayMatch = text.match(/\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+(\d{1,2})(?:\s+(\d{4}))?\b/);
      if (monthDayMatch) {
        const monthStr = monthDayMatch[1];
        const day = parseInt(monthDayMatch[2]);
        const month = MONTH_MAP[monthStr];
        if (month) {
          const parts = getDayPartsInTz(referenceDate, timezone);
          const year = monthDayMatch[3] ? parseInt(monthDayMatch[3]) : parts.year;
          try {
            const padM = month.toString().padStart(2, '0');
            const padD = day.toString().padStart(2, '0');
            const d = parseDateInTz(`${year}-${padM}-${padD}`, timezone);
            result.date = d;
            result.confidence = 'exact';
          } catch { /* invalid date */ }
        }
      }
    }
  }

  // 2. Relative: today, tomorrow, day after tomorrow, kal, parson
  if (!result.date) {
    const today = startOfDayInTz(timezone, referenceDate);

    if (/\b(today|aaj|aaj)\b/.test(text)) {
      result.date = today;
      result.confidence = 'exact';
    } else if (/\b(tomorrow|kal|kl)\b/.test(text)) {
      result.date = addDaysInTz(today, 1, timezone);
      result.confidence = 'exact';
    } else if (/\b(day after tomorrow|parson|parso)\b/.test(text)) {
      result.date = addDaysInTz(today, 2, timezone);
      result.confidence = 'exact';
    }
  }

  // 3. Next [weekday]
  if (!result.date) {
    const nextMatch = text.match(/(?:next|agle|agla|agali)\s+(\w+)/);
    if (nextMatch) {
      const day = WEEKDAY_MAP[nextMatch[1]];
      if (day !== undefined) {
        result.date = getNextWeekdayInTz(referenceDate, day, timezone);
        result.confidence = 'exact';
      }
    }
  }

  // 4. This [weekday] or just weekday name
  if (!result.date) {
    for (const [name, day] of Object.entries(WEEKDAY_MAP)) {
      if (text.includes(name)) {
        result.date = getNextWeekdayInTz(referenceDate, day, timezone);
        result.confidence = 'inferred';
        break;
      }
    }
  }

  // 5. "in X days"
  if (!result.date) {
    const inDaysMatch = text.match(/in\s+(\d+)\s+days?/);
    if (inDaysMatch) {
      const today = startOfDayInTz(timezone, referenceDate);
      result.date = addDaysInTz(today, parseInt(inDaysMatch[1]), timezone);
      result.confidence = 'exact';
    }
  }

  // 6. "next week"
  if (!result.date) {
    if (/\b(next week|agle hafte|agle week)\b/.test(text)) {
      result.date = getNextWeekdayInTz(referenceDate, 1, timezone); // Next Monday
      result.confidence = 'inferred';
    }
  }

  // Extract time preference
  for (const [pattern, time] of Object.entries(TIME_PERIOD_MAP)) {
    if (text.includes(pattern)) {
      result.timePreference = time;
      break;
    }
  }

  // Parse explicit time: "3pm", "3:30 PM", "15:00", "3 baje"
  // IMPORTANT: Must NOT match numbers inside date patterns (e.g., "11/5/2026" should NOT extract 11 as a time)
  if (!result.timePreference) {
    // First strip out date patterns to avoid false matches
    const textWithoutDates = text
      .replace(/\d{1,2}[\/-]\d{1,2}[\/-]\d{2,4}/g, '')  // DD/MM/YYYY
      .replace(/\d{4}[\/-]\d{1,2}[\/-]\d{1,2}/g, '')     // YYYY-MM-DD
      .replace(/\d{1,2}[\/-]\d{1,2}/g, '')                // DD/MM
      .trim();

    if (textWithoutDates) {
      const timeMatch = textWithoutDates.match(/(\d{1,2})(?::(\d{2}))?\s*(am|pm|baje)/i);
      if (timeMatch) {
        let hour = parseInt(timeMatch[1]);
        const minute = timeMatch[2] ? parseInt(timeMatch[2]) : 0;
        const period = timeMatch[3]?.toLowerCase();

        if (period === 'pm' && hour < 12) hour += 12;
        if (period === 'am' && hour === 12) hour = 0;
        if (period === 'baje' && hour < 12 && hour >= 1 && hour <= 6) hour += 12;

        if (hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59) {
          result.timePreference = { hour, minute };
        }
      }

      // Also try HH:MM 24-hour format (must have colon to be unambiguous)
      if (!result.timePreference) {
        const time24Match = textWithoutDates.match(/\b(\d{1,2}):(\d{2})\b/);
        if (time24Match) {
          const hour = parseInt(time24Match[1]);
          const minute = parseInt(time24Match[2]);
          if (hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59) {
            result.timePreference = { hour, minute };
          }
        }
      }
    }
  }

  return result;
}
