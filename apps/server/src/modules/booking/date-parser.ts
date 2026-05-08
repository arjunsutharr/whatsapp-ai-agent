/**
 * Deterministic natural-language date parser.
 * Resolves relative date expressions like "tomorrow", "next Monday", "after lunch"
 * into concrete Date objects. No AI involved.
 */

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

export interface ParsedDate {
  date: Date | null;
  timePreference?: { hour: number; minute: number };
  confidence: 'exact' | 'inferred' | 'none';
  raw: string;
}

/**
 * Parse a natural language date reference into a concrete date.
 * All dates returned in the specified timezone context.
 */
export function parseNaturalDate(input: string, referenceDate: Date = new Date()): ParsedDate {
  const text = input.toLowerCase().trim();
  const result: ParsedDate = { date: null, confidence: 'none', raw: input };

  // 1. Exact date: YYYY-MM-DD or DD/MM/YYYY or DD-MM-YYYY
  const isoMatch = text.match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (isoMatch) {
    const d = new Date(parseInt(isoMatch[1]), parseInt(isoMatch[2]) - 1, parseInt(isoMatch[3]));
    if (!isNaN(d.getTime())) {
      result.date = d;
      result.confidence = 'exact';
    }
  }

  const dmyMatch = !result.date && text.match(/(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})/);
  if (dmyMatch) {
    const d = new Date(parseInt(dmyMatch[3]), parseInt(dmyMatch[2]) - 1, parseInt(dmyMatch[1]));
    if (!isNaN(d.getTime())) {
      result.date = d;
      result.confidence = 'exact';
    }
  }

  // 2. Relative: today, tomorrow, day after tomorrow, kal, parson
  if (!result.date) {
    const today = new Date(referenceDate);
    today.setHours(0, 0, 0, 0);

    if (/\b(today|aaj|aaj)\b/.test(text)) {
      result.date = today;
      result.confidence = 'exact';
    } else if (/\b(tomorrow|kal|kl)\b/.test(text)) {
      result.date = addDays(today, 1);
      result.confidence = 'exact';
    } else if (/\b(day after tomorrow|parson|parso)\b/.test(text)) {
      result.date = addDays(today, 2);
      result.confidence = 'exact';
    }
  }

  // 3. Next [weekday]
  if (!result.date) {
    const nextMatch = text.match(/(?:next|agle|agla|agali)\s+(\w+)/);
    if (nextMatch) {
      const day = WEEKDAY_MAP[nextMatch[1]];
      if (day !== undefined) {
        result.date = getNextWeekday(referenceDate, day);
        result.confidence = 'exact';
      }
    }
  }

  // 4. This [weekday] or just weekday name
  if (!result.date) {
    for (const [name, day] of Object.entries(WEEKDAY_MAP)) {
      if (text.includes(name)) {
        result.date = getNextWeekday(referenceDate, day);
        result.confidence = 'inferred';
        break;
      }
    }
  }

  // 5. "in X days"
  if (!result.date) {
    const inDaysMatch = text.match(/in\s+(\d+)\s+days?/);
    if (inDaysMatch) {
      const today = new Date(referenceDate);
      today.setHours(0, 0, 0, 0);
      result.date = addDays(today, parseInt(inDaysMatch[1]));
      result.confidence = 'exact';
    }
  }

  // 6. "next week"
  if (!result.date) {
    if (/\b(next week|agle hafte|agle week)\b/.test(text)) {
      result.date = getNextWeekday(referenceDate, 1); // Next Monday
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
  if (!result.timePreference) {
    const timeMatch = text.match(/(\d{1,2})(?::(\d{2}))?\s*(am|pm|baje)?/i);
    if (timeMatch) {
      let hour = parseInt(timeMatch[1]);
      const minute = timeMatch[2] ? parseInt(timeMatch[2]) : 0;
      const period = timeMatch[3]?.toLowerCase();

      if (period === 'pm' && hour < 12) hour += 12;
      if (period === 'am' && hour === 12) hour = 0;
      if (period === 'baje' && hour < 12 && hour >= 1 && hour <= 6) hour += 12; // Assume PM for "3 baje"

      if (hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59) {
        result.timePreference = { hour, minute };
      }
    }
  }

  return result;
}

function addDays(date: Date, days: number): Date {
  const d = new Date(date);
  d.setDate(d.getDate() + days);
  return d;
}

function getNextWeekday(from: Date, targetDay: number): Date {
  const d = new Date(from);
  d.setHours(0, 0, 0, 0);
  const currentDay = d.getDay();
  let daysAhead = targetDay - currentDay;
  if (daysAhead <= 0) daysAhead += 7;
  d.setDate(d.getDate() + daysAhead);
  return d;
}
