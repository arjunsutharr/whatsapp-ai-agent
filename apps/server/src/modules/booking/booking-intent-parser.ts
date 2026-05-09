/**
 * AI-powered intent parser for booking conversations.
 * Uses a lightweight Gemini call to understand user intent in context,
 * then returns structured data for the deterministic engine.
 */

import { GoogleGenerativeAI } from '@google/generative-ai';
import { createModuleLogger } from '../../infra/logger.js';
import { getDayPartsInTz, getBusinessTimezone } from '../../infra/date-utils.js';
import { getGeminiApiKeys } from '../../infra/service-registry.js';

const log = createModuleLogger('booking:intent');

let keyIndex = 0;

function getModel() {
  const keys = getGeminiApiKeys();
  if (keys.length === 0) throw new Error('No Gemini API keys registered — call setGeminiApiKeys() first');
  const key = keys[keyIndex % keys.length];
  keyIndex++;
  const ai = new GoogleGenerativeAI(key);
  return ai.getGenerativeModel({
    model: 'gemini-2.0-flash',
    generationConfig: { maxOutputTokens: 100, temperature: 0 },
  });
}

export type BookingStep = 'ASK_DATE' | 'ASK_TIME' | 'CONFIRM' | 'CANCEL_CONFIRM' | 'RESCHEDULE_DATE' | 'RESCHEDULE_TIME';

export interface ParsedBookingIntent {
  action: 'select_option' | 'provide_date' | 'provide_time' | 'confirm' | 'deny' | 'cancel_flow' | 'show_slots' | 'change_date' | 'unknown';
  value?: string; // The extracted value (option number, date text, time text)
  raw: string;
}

/** Sanitize user input before embedding in AI prompts to prevent injection */
function sanitizeForPrompt(input: string): string {
  return input
    .replace(/["""]/g, "'")  // Neutralize quote escapes
    .replace(/\n/g, ' ')     // Flatten newlines (prevents instruction injection)
    .replace(/\r/g, '')      // Remove carriage returns
    .slice(0, 200);          // Cap length to prevent token abuse
}

async function getStepPrompts(): Promise<Record<BookingStep, string>> {
  const tz = await getBusinessTimezone();
  const p = getDayPartsInTz(new Date(), tz);
  const todayStr = `${String(p.day).padStart(2,'0')}/${String(p.month).padStart(2,'0')}/${p.year}`;

  return {
  ASK_DATE: `You are parsing a user's reply during an appointment booking flow.
The user was shown 3 date options:
1. Tomorrow
2. Day after tomorrow
3. Other Date

They may also type a date directly in ANY format — conversational, formal, abbreviated, Hindi, Hinglish, etc.
They may also want to cancel the booking flow.

Today's date is: ${todayStr}

Parse the user's message and respond with EXACTLY one line in this format:
ACTION:VALUE

Where ACTION is one of:
- select_option:1 (if they pick option 1 / tomorrow / first one / pehla)
- select_option:2 (if they pick option 2 / day after / second / doosra)
- select_option:3 (if they pick option 3 / other / different / koi aur)
- provide_date:DD/MM/YYYY (if they typed a specific date — ALWAYS convert to DD/MM/YYYY format)
- cancel_flow (if they want to stop/exit/cancel the booking)
- unknown (if you cannot determine intent)

IMPORTANT: For provide_date, ALWAYS convert the date to DD/MM/YYYY format. Never return raw text.

Examples:
"1" → select_option:1
"first one" → select_option:1
"pehla wala" → select_option:1
"tomorrow" → select_option:1
"the second one" → select_option:2
"other" → select_option:3
"next friday" → provide_date:16/05/2026
"15/05" → provide_date:15/05/2026
"how about 13th may" → provide_date:13/05/2026
"may 20" → provide_date:20/05/2026
"agla somvaar" → provide_date:12/05/2026
"nahi chahiye" → cancel_flow
"never mind" → cancel_flow`,

  ASK_TIME: `You are parsing a user's reply during appointment slot selection.
The user was shown numbered time slots (e.g., 1. 02:00 PM - 02:30 PM, 2. 03:00 PM, etc.)
They may want to select a slot, see all available slots, change the date, or cancel.
They may respond in English, Hindi, Hinglish, or any casual format.

Parse the user's message and respond with EXACTLY one line:
ACTION:VALUE

Where ACTION is one of:
- select_option:N (if they pick slot number N, or say "first", "third", ordinal numbers, or indicate a specific numbered option)
- provide_time:H:MM AM/PM (if they specify a time — ALWAYS convert to standard format like "4:00 PM")
- show_slots (if they want to see all slots / other slots / more options)
- change_date (if they want a different date / another day)
- cancel_flow (if they want to stop/exit)
- unknown

IMPORTANT: For provide_time, ALWAYS normalize the time to "H:MM AM/PM" format. Never return raw Hinglish.

Examples:
"2" → select_option:2
"the third one" → select_option:3
"teesra" → select_option:3
"3pm" → provide_time:3:00 PM
"4bje theek h" → provide_time:4:00 PM
"4 baje" → provide_time:4:00 PM
"shaam 5 baje" → provide_time:5:00 PM
"subah 10 baje" → provide_time:10:00 AM
"morning" → provide_time:10:00 AM
"afternoon" → provide_time:2:00 PM
"dopahar ko" → provide_time:2:00 PM
"show all slots" → show_slots
"other slots" → show_slots
"sab dikhao" → show_slots
"more options" → show_slots
"different date" → change_date
"another day" → change_date
"leave it" → cancel_flow`,

  CONFIRM: `You are parsing a user's reply to confirm an appointment.
The user was asked to confirm (Yes/No). They may also want to see other time slots.

Parse the user's message and respond with EXACTLY one line:
ACTION

Where ACTION is one of:
- confirm (if yes/ok/sure/haan/ha/book it/ji/theek hai/done)
- deny (if no/nahi/change/different/naa/cancel this/show other slots/other options/more slots/show all)
- cancel_flow (if they want to exit entirely)
- unknown

Examples:
"yes" → confirm
"1" → confirm
"sure thing" → confirm
"ha bhai" → confirm
"no change it" → deny
"2" → deny
"nahi" → deny
"show other slots" → deny
"other options" → deny
"show all available" → deny
"more slots" → deny
"aur dikhao" → deny
"cancel" → cancel_flow`,

  CANCEL_CONFIRM: `Parse the user's reply to confirm cancellation.
ACTION: confirm | deny | unknown`,

  RESCHEDULE_DATE: `Same as ASK_DATE. Parse date selection.
ACTION:VALUE format: select_option:N | provide_date:TEXT | cancel_flow | unknown`,

  RESCHEDULE_TIME: `Same as ASK_TIME. Parse slot selection.
ACTION:VALUE format: select_option:N | provide_time:TEXT | cancel_flow | unknown`,
  };
}

export async function parseBookingIntent(
  step: BookingStep,
  userMessage: string,
): Promise<ParsedBookingIntent> {
  try {
    const stepPrompts = await getStepPrompts();
    const safe = sanitizeForPrompt(userMessage);
    const prompt = `${stepPrompts[step]}\n\nUser message: "${safe}"\n\nRespond with ONLY the ACTION:VALUE line, nothing else.`;

    const result = await getModel().generateContent(prompt);
    const response = result.response.text().trim();

    log.debug({ step, userMessage, parsed: response }, 'Intent parsed');

    return parseResponse(response, userMessage);
  } catch (err: any) {
    log.warn({ step, userMessage, error: err.message }, 'Intent parsing failed — falling back');
    return { action: 'unknown', raw: userMessage };
  }
}

function parseResponse(response: string, raw: string): ParsedBookingIntent {
  const line = response.split('\n')[0].trim();

  if (line === 'confirm') return { action: 'confirm', raw };
  if (line === 'deny') return { action: 'deny', raw };
  if (line === 'cancel_flow') return { action: 'cancel_flow', raw };
  if (line === 'show_slots') return { action: 'show_slots', raw };
  if (line === 'change_date') return { action: 'change_date', raw };
  if (line === 'unknown') return { action: 'unknown', raw };

  if (line.startsWith('select_option:')) {
    return { action: 'select_option', value: line.split(':')[1], raw };
  }
  if (line.startsWith('provide_date:')) {
    return { action: 'provide_date', value: line.substring('provide_date:'.length).trim(), raw };
  }
  if (line.startsWith('provide_time:')) {
    return { action: 'provide_time', value: line.substring('provide_time:'.length).trim(), raw };
  }

  return { action: 'unknown', raw };
}

/**
 * Last-resort AI date extraction.
 * When deterministic parser AND intent parser both fail,
 * ask AI directly: "what date does this text refer to?"
 * Returns DD/MM/YYYY or null.
 */
export async function extractDateWithAI(text: string): Promise<string | null> {
  try {
    const p = getDayPartsInTz(new Date(), await getBusinessTimezone());
    const today = `${String(p.day).padStart(2,'0')}/${String(p.month).padStart(2,'0')}/${p.year}`;
    const prompt = `Today is ${today}.
Extract the date from this text and return ONLY the date in DD/MM/YYYY format.
If no date can be determined, return "NONE".

Text: "${text}"

Respond with ONLY DD/MM/YYYY or NONE, nothing else.`;

    const result = await getModel().generateContent(prompt);
    const response = result.response.text().trim();

    log.debug({ text, extracted: response }, 'AI date extraction');

    if (response === 'NONE' || !response.match(/^\d{1,2}\/\d{1,2}\/\d{4}$/)) {
      return null;
    }
    return response;
  } catch (err: any) {
    log.warn({ text, error: err.message }, 'AI date extraction failed');
    return null;
  }
}
