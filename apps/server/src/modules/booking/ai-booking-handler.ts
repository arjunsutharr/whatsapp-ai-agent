/**
 * AI Booking Handler.
 *
 * Manages the booking conversation flow WITHOUT generating scheduling data.
 * AI only:
 * - Collects customer preferences
 * - Presents available slots from deterministic engine
 * - Confirms selections
 * - Delegates all scheduling to backend services
 *
 * Conversation state is stored in Redis (not chat metadata).
 */

import type Redis from 'ioredis';
import { prisma, AppointmentStatus } from '@repo/database';
import * as engine from './scheduling-engine.js';
import { parseNaturalDate } from './date-parser.js';
import * as gcal from './google-calendar.js';
import { getCalendarSyncQueue } from './queues.js';
import { scheduleReminders } from './reminder-scheduler.js';
import { cancelReminders } from './reminder-scheduler.js';
import { reserveSlot, releaseReservation } from './scheduling-engine.js';
import type { BookingConversationState, TimeSlot, BookingResponse } from './types.js';
import { parseBookingIntent, extractDateWithAI } from './booking-intent-parser.js';
import { createModuleLogger } from '../../infra/logger.js';
import {
  formatDateInTz,
  parseDateInTz,
  getDayPartsInTz,
  addDaysInTz,
  startOfDayInTz,
  isDateInPast,
  formatDisplayDateInTz,
  formatTimeInTz,
  getTimePartsInTz,
  getBusinessTimezone,
} from '../../infra/date-utils.js';

const log = createModuleLogger('booking:ai-handler');

const BOOKING_STATE_PREFIX = 'booking:conv:';
const STATE_TTL = 600; // 10 minutes

// ============================
// State Management (Redis)
// ============================

async function getState(redis: Redis, chatId: string): Promise<BookingConversationState | null> {
  const raw = await redis.get(`${BOOKING_STATE_PREFIX}${chatId}`);
  return raw ? JSON.parse(raw) : null;
}

async function setState(redis: Redis, chatId: string, state: BookingConversationState): Promise<void> {
  await redis.set(`${BOOKING_STATE_PREFIX}${chatId}`, JSON.stringify(state), 'EX', STATE_TTL);
}

async function clearState(redis: Redis, chatId: string): Promise<void> {
  await redis.del(`${BOOKING_STATE_PREFIX}${chatId}`);
}

/** Resolve Contact identity from a Chat — returns contactId and human-friendly displayPhone */
async function resolveContactForChat(chatId: string, phoneNumber: string): Promise<{ contactId: string | null; displayPhone: string }> {
  try {
    const chat = await prisma.chat.findUnique({ where: { id: chatId } });
    if (chat?.contactId) {
      const { IdentityService } = await import('../identity/identity-service.js');
      const svc = new IdentityService();
      const display = await svc.getDisplayPhone(chat.contactId);
      return { contactId: chat.contactId, displayPhone: display };
    }
    if (chat?.resolvedPhoneNumber) {
      return { contactId: null, displayPhone: chat.resolvedPhoneNumber };
    }
  } catch { /* fall through */ }
  return { contactId: null, displayPhone: phoneNumber.replace(/\D/g, '') };
}

/** Validate a customer name — must be 2+ alpha chars, not just dots/numbers/symbols */
function isValidName(name: string | null | undefined): boolean {
  if (!name) return false;
  const cleaned = name.trim();
  if (cleaned.length < 2) return false;
  if (/^\d+$/.test(cleaned)) return false;
  if (/^[^a-zA-Z\u0900-\u097F]+$/.test(cleaned)) return false; // Only symbols/dots
  return true;
}

// ============================
// Main Handler
// ============================

export async function handleBookingMessage(
  chatId: string,
  phoneNumber: string,
  text: string,
  customerName: string | null,
  redis: Redis,
): Promise<BookingResponse> {
  const lowered = text.toLowerCase().trim();

  // Check booking enabled
  const settings = await prisma.bookingSettings.findUnique({ where: { id: 'default' } });
  if (settings && !settings.bookingEnabled) {
    return { type: 'text', text: 'Appointment booking is currently unavailable. Please try again later.' };
  }

  // ALWAYS load state first — routing depends on whether a flow is active
  let state = await getState(redis, chatId);

  // ============================
  // Cancel intent routing (context-dependent)
  // ============================
  const isCancelIntent = /\b(cancel|nevermind|never mind|nahi|nahi chahiye|chhodo|leave it)\b/.test(lowered);

  if (isCancelIntent) {
    // If there's an active booking FLOW (mid-conversation), cancel the flow
    if (state && state.step !== 'EXISTING_APPOINTMENT') {
      if (state.reservationKey) await releaseReservation(redis, state.reservationKey);
      await clearState(redis, chatId);

      // But if they specifically said "cancel [it/that/appointment]", handle that too
      if (/\b(cancel\s*(it|that|this|those|them|karo|kar\s*do|appointment|booking)(\s+too)?|appointment\s*cancel|booking\s*cancel|hata\s*do)\b/.test(lowered)) {
        return handleCancelRequest(chatId, phoneNumber, redis);
      }

      return { type: 'text', text: 'No problem! Let me know if you need anything else. 🙏' };
    }

    // No active flow OR in EXISTING_APPOINTMENT state — treat as appointment cancel
    if (!state || state.step === 'EXISTING_APPOINTMENT') {
      await clearState(redis, chatId);
      return handleCancelRequest(chatId, phoneNumber, redis);
    }
  }

  // ============================
  // EXISTING_APPOINTMENT state — handle follow-up after "you already have an appointment"
  // ============================
  if (state?.step === 'EXISTING_APPOINTMENT') {
    await clearState(redis, chatId);

    if (/\b(reschedule|change|different|time)\b/.test(lowered)) {
      return handleRescheduleStart(chatId, phoneNumber, redis);
    }

    // Any other message — fall through to normal AI
    return null as any;
  }

  // If user sends a greeting or unrelated message while in a booking flow, exit booking
  if (state && /^(hi|hello|hey|hii|hiii|namaste|namaskar|hola|good morning|good afternoon|good evening|thanks|thank you|ok|okay|bye|tata)$/i.test(lowered)) {
    if (state.reservationKey) {
      await releaseReservation(redis, state.reservationKey);
    }
    await clearState(redis, chatId);
    return null as any; // Signal pipeline to fall through to normal AI
  }

  // Check for cancel existing appointment (no active flow)
  if (!state && /\b(cancel\s*(it|that|this|those|them|karo|kar\s*do|appointment|booking)(\s+too)?|appointment\s*cancel|booking\s*cancel|mera\s*appointment\s*cancel|hata\s*do|cancel\s*kar\s*dijiye)\b/.test(lowered)) {
    return handleCancelRequest(chatId, phoneNumber, redis);
  }

  // Check for reschedule
  if (!state && /\b(reschedule|change.*time|change.*appointment|time change|rebook)\b/.test(lowered)) {
    return handleRescheduleStart(chatId, phoneNumber, redis);
  }

  // Check for view appointments
  if (!state && /\b(my appointment|mera appointment|my booking|appointments|upcoming)\b/.test(lowered)) {
    return handleViewAppointments(chatId, phoneNumber);
  }

  if (!state) {
    // Check if user already has an active booking (using Contact identity)
    const maxActive = settings?.maxActivePerUser || 1;
    let activeBookings: any[] = [];

    try {
      const chatRecord = await prisma.chat.findUnique({ where: { id: chatId } });

      if (chatRecord?.contactId) {
        // Primary: search by contactId (reliable — no LID/phone mismatch)
        activeBookings = await prisma.appointment.findMany({
          where: {
            contactId: chatRecord.contactId,
            status: { in: [AppointmentStatus.PENDING, AppointmentStatus.CONFIRMED] },
            endTimeUtc: { gt: new Date() },
          },
          orderBy: { startTimeUtc: 'asc' },
          take: 1,
        });
      }

      // Fallback: search by phone (backward compat for old bookings without contactId)
      if (activeBookings.length === 0) {
        let realPhone = phoneNumber.replace(/\D/g, '');
        if (chatRecord?.resolvedPhoneNumber) {
          realPhone = chatRecord.resolvedPhoneNumber;
        } else if (chatRecord?.remoteJid?.endsWith('@s.whatsapp.net')) {
          realPhone = chatRecord.remoteJid.split('@')[0];
        }

        const phonesToCheck = [realPhone];
        if (realPhone !== phoneNumber.replace(/\D/g, '')) {
          phonesToCheck.push(phoneNumber.replace(/\D/g, ''));
        }

        activeBookings = await prisma.appointment.findMany({
          where: {
            phoneNumber: { in: phonesToCheck },
            status: { in: [AppointmentStatus.PENDING, AppointmentStatus.CONFIRMED] },
            endTimeUtc: { gt: new Date() },
          },
          orderBy: { startTimeUtc: 'asc' },
          take: 1,
        });
      }
    } catch { /* proceed without existing booking check */ }

    if (activeBookings.length >= maxActive) {
      const existing = activeBookings[0];
      const tz = await getBusinessTimezone();

      // Set state so the NEXT message is handled in context
      await setState(redis, chatId, { step: 'EXISTING_APPOINTMENT' } as BookingConversationState);

      return {
        type: 'text',
        text: `You already have an active appointment:\n\n📅 *${formatDate(existing.startTimeUtc, tz)}*\n🕐 *${formatTime(existing.startTimeUtc, tz)} - ${formatTime(existing.endTimeUtc, tz)}*\n📋 ID: *${existing.shortId || existing.id.slice(-6).toUpperCase()}*\n\nYou can:\n• Type *"reschedule"* to change the time\n• Type *"cancel it"* to cancel\n• Book a new one after cancelling`,
      };
    }

    // Fresh booking flow — never pre-fill name from WhatsApp push name
    // Always ask the user to provide their name during the booking
    state = { step: 'ASK_DATE', customerName: undefined };
    await setState(redis, chatId, state);

    // Compute quick-date buttons using business timezone
    const tz = await getBusinessTimezone();
    const now = new Date();
    const tomorrowDate = addDaysInTz(now, 1, tz);
    const dayAfterDate = addDaysInTz(now, 2, tz);
    const tomorrowParts = getDayPartsInTz(tomorrowDate, tz);
    const dayAfterParts = getDayPartsInTz(dayAfterDate, tz);

    return {
      type: 'buttons',
      body: '📅 I\'d love to help you book an appointment!\n\nPick a date or type your preferred date:',
      buttons: [
        { id: 'tomorrow', text: `Tomorrow (${tomorrowParts.dayName})` },
        { id: 'day_after', text: `${dayAfterParts.dayName} (${dayAfterParts.day}/${dayAfterParts.month})` },
        { id: 'other_date', text: 'Other Date' },
      ],
      footer: 'You can also type: next Monday, 15/05, etc.',
    };
  }

  // Route based on step
  // Safety: if state exists but lacks critical fields, it may be corrupted — reset
  if (state && !state.step) {
    log.warn({ chatId }, 'Booking state missing step — resetting');
    await clearState(redis, chatId);
    return { type: 'text', text: 'Your booking session has expired. Would you like to start a new booking?' };
  }

  switch (state.step) {
    case 'ASK_DATE':
      return handleDateSelection(chatId, text, state, redis, await getBusinessTimezone(), settings);

    case 'ASK_TIME':
      return handleTimeSelection(chatId, phoneNumber, text, state, redis, customerName);

    case 'ASK_NAME':
      return handleNameCollection(chatId, text, state, redis);

    case 'CONFIRM':
      return handleConfirmation(chatId, phoneNumber, text, state, redis, customerName);

    case 'RESCHEDULE_DATE':
      return handleRescheduleDateSelection(chatId, text, state, redis, await getBusinessTimezone());

    case 'RESCHEDULE_TIME':
      return handleRescheduleTimeSelection(chatId, phoneNumber, text, state, redis, customerName);

    default:
      await clearState(redis, chatId);
      return { type: 'text', text: 'Something went wrong with the booking flow. Let\'s start fresh — would you like to book an appointment?' };
  }
}

// ============================
// Step Handlers
// ============================

async function handleDateSelection(
  chatId: string,
  text: string,
  state: BookingConversationState,
  redis: Redis,
  timezone: string,
  bookingSettings?: any,
): Promise<BookingResponse> {
  const trimmed = text.trim().toLowerCase();

  // Fast deterministic path for obvious inputs (no AI call needed)
  let dateText: string | null = null;
  if (trimmed === '1' || trimmed === 'tomorrow') {
    dateText = 'tomorrow';
  } else if (trimmed === '2') {
    const d = addDaysInTz(new Date(), 2, timezone);
    const parts = getDayPartsInTz(d, timezone);
    dateText = `${parts.day}/${parts.month}/${parts.year}`;
  } else if (trimmed === '3' || trimmed === 'other' || trimmed === 'other date') {
    return { type: 'text', text: 'Please type your preferred date.\n\nExamples: "next Monday", "15/05", "this Friday"' };
  }

  // If not a simple numeric pick, try AI intent parsing
  if (!dateText) {
    const intent = await parseBookingIntent('ASK_DATE', text);

    if (intent.action === 'cancel_flow') {
      if (state.reservationKey) await releaseReservation(redis, state.reservationKey);
      await clearState(redis, chatId);
      return null as any;
    }

    if (intent.action === 'select_option') {
      if (intent.value === '1') dateText = 'tomorrow';
      else if (intent.value === '2') {
        const d = addDaysInTz(new Date(), 2, timezone);
        const parts = getDayPartsInTz(d, timezone);
        dateText = `${parts.day}/${parts.month}/${parts.year}`;
      } else if (intent.value === '3') {
        return { type: 'text', text: 'Please type your preferred date.\n\nExamples: "next Monday", "15/05", "this Friday"' };
      }
    } else if (intent.action === 'provide_date' && intent.value) {
      dateText = intent.value;
    }

    // Final fallback — try raw text directly
    if (!dateText) dateText = text;
  }

  const parsed = parseNaturalDate(dateText, timezone);

  // AI fallback: if deterministic parser failed, ask AI to extract date as DD/MM/YYYY
  if (!parsed.date) {
    const aiDate = await extractDateWithAI(text);
    if (aiDate) {
      const reParsed = parseNaturalDate(aiDate, timezone);
      if (reParsed.date) {
        parsed.date = reParsed.date;
        parsed.confidence = reParsed.confidence;
        parsed.timePreference = reParsed.timePreference || parsed.timePreference;
      }
    }
  }

  if (!parsed.date) {
    return { type: 'text', text: 'I couldn\'t understand that date. Could you try again?\n\nExamples: "tomorrow", "next Monday", "20/05/2026"' };
  }

  if (isDateInPast(parsed.date, timezone)) {
    return { type: 'text', text: 'That date is in the past. Please choose a future date.' };
  }

  const settings = bookingSettings || await prisma.bookingSettings.findUnique({ where: { id: 'default' } });
  const maxDays = settings?.maxDaysAhead || 30;
  const maxDate = addDaysInTz(new Date(), maxDays, timezone);
  if (parsed.date > maxDate) {
    return { type: 'text', text: `We can only accept bookings up to ${maxDays} days ahead. Please choose an earlier date.` };
  }

  let googleEvents: { start: Date; end: Date }[] = [];
  try {
    const dayEnd = addDaysInTz(parsed.date, 1, timezone);
    googleEvents = await gcal.getCalendarEvents(parsed.date, dayEnd);
  } catch { /* proceed without */ }

  const slots = await engine.getAvailableSlots(parsed.date, timezone, googleEvents);
  const available = slots.filter(s => s.available);

  if (available.length === 0) {
    return { type: 'text', text: `Sorry, there are no available slots on ${formatDate(parsed.date, timezone)}.\n\nWould you like to try another date?` };
  }

  // If time preference provided, auto-select closest
  if (parsed.timePreference) {
    const preferred = findClosestSlot(available, parsed.timePreference, timezone);
    if (preferred) {
      state.step = 'CONFIRM';
      state.preferredDate = formatDateInTz(parsed.date, timezone);
      state.selectedSlot = { start: preferred.start.toISOString(), end: preferred.end.toISOString() };
      await setState(redis, chatId, state);

      return {
        type: 'buttons',
        body: `Great! I found a slot close to your preference:\n\n📅 *${formatDate(parsed.date, timezone)}*\n🕐 *${formatTime(preferred.start, timezone)} - ${formatTime(preferred.end, timezone)}*`,
        buttons: [
          { id: 'yes', text: '✅ Confirm' },
          { id: 'no', text: '❌ Change' },
        ],
        footer: 'Tap to confirm or change',
      };
    }
  }

  // Show slots as list message
  state.step = 'ASK_TIME';
  state.preferredDate = formatDateInTz(parsed.date, timezone);
  await setState(redis, chatId, state);

  const slotRows = available.slice(0, 10).map((s, i) => ({
    id: `slot_${i + 1}`,
    title: `${formatTime(s.start, timezone)} - ${formatTime(s.end, timezone)}`,
    description: `Slot ${i + 1}`,
  }));

  return {
    type: 'list',
    body: `📅 Available slots on *${formatDate(parsed.date, timezone)}*\n\nSelect a time slot:`,
    buttonText: '🕐 View Slots',
    sections: [{ title: 'Available Slots', rows: slotRows }],
    footer: available.length > 10 ? `${available.length - 10} more slots available` : undefined,
  };
}

async function handleTimeSelection(
  chatId: string,
  phoneNumber: string,
  text: string,
  state: BookingConversationState,
  redis: Redis,
  customerName: string | null,
): Promise<BookingResponse> {
  if (!state.preferredDate) {
    state.step = 'ASK_DATE';
    await setState(redis, chatId, state);
    return { type: 'text', text: 'Let\'s start over. What date would you like to book?' };
  }

  const settings = await prisma.bookingSettings.findUnique({ where: { id: 'default' } });
  const timezone = await getBusinessTimezone();
  const dateObj = parseDateInTz(state.preferredDate, timezone);

  let googleEvents: { start: Date; end: Date }[] = [];
  try {
    const dayEnd = addDaysInTz(dateObj, 1, timezone);
    googleEvents = await gcal.getCalendarEvents(dateObj, dayEnd);
  } catch { /* proceed without */ }

  const slots = await engine.getAvailableSlots(dateObj, timezone, googleEvents);
  const available = slots.filter(s => s.available);

  // Fast path: plain number or slot_N
  let num = NaN;
  const trimmed = text.trim();
  const plainNum = parseInt(trimmed);
  const slotMatch = trimmed.match(/^slot_(\d+)$/);

  if (slotMatch) {
    num = parseInt(slotMatch[1]);
  } else if (!isNaN(plainNum) && trimmed === String(plainNum)) {
    num = plainNum;
  }

  // If not a simple number, check for "show all slots" / "show other" patterns
  const showAllPattern = /\b(show|dekha|dikhao|dikha|batao|all|sab|other|aur|sabhi|more).*(slot|time|option|available|opening)\b|\b(slot|time|option|available).*(show|dekha|dikhao|dikha|batao|all|sab|other|aur|sabhi|more)\b/i;
  if (isNaN(num) && showAllPattern.test(text)) {
    // Re-display the full slot list
    const slotRows = available.slice(0, 10).map((s, i) => ({
      id: `slot_${i + 1}`,
      title: `${formatTime(s.start, timezone)} - ${formatTime(s.end, timezone)}`,
      description: `Slot ${i + 1}`,
    }));

    return {
      type: 'list',
      body: `📅 Here are all available slots on *${formatDate(dateObj, timezone)}*\n\nSelect a time slot:`,
      buttonText: '🕐 View Slots',
      sections: [{ title: 'Available Slots', rows: slotRows }],
      footer: available.length > 10 ? `${available.length - 10} more slots available` : undefined,
    };
  }

  // Fast path: "different date" / "another day" patterns
  const changeDatePattern = /\b(different|another|other|change|dusri|alag)\s*(date|day|din|tarikh)\b/i;
  if (isNaN(num) && changeDatePattern.test(text)) {
    state.step = 'ASK_DATE';
    state.preferredDate = undefined;
    state.selectedSlot = undefined;
    await setState(redis, chatId, state);
    return { type: 'text', text: 'Sure! What date would you like instead?\n\nExamples: "tomorrow", "next Monday", "15/05"' };
  }

  // If not a simple number, use AI
  if (isNaN(num)) {
    const intent = await parseBookingIntent('ASK_TIME', text);

    if (intent.action === 'cancel_flow') {
      if (state.reservationKey) await releaseReservation(redis, state.reservationKey);
      await clearState(redis, chatId);
      return null as any;
    }

    // AI detected "show all slots" intent
    if (intent.action === 'show_slots') {
      const slotRows = available.slice(0, 10).map((s, i) => ({
        id: `slot_${i + 1}`,
        title: `${formatTime(s.start, timezone)} - ${formatTime(s.end, timezone)}`,
        description: `Slot ${i + 1}`,
      }));

      return {
        type: 'list',
        body: `📅 Here are all available slots on *${formatDate(dateObj, timezone)}*\n\nSelect a time slot:`,
        buttonText: '🕐 View Slots',
        sections: [{ title: 'Available Slots', rows: slotRows }],
        footer: available.length > 10 ? `${available.length - 10} more slots available` : undefined,
      };
    }

    // AI detected "change date" intent
    if (intent.action === 'change_date') {
      state.step = 'ASK_DATE';
      state.preferredDate = undefined;
      state.selectedSlot = undefined;
      await setState(redis, chatId, state);
      return { type: 'text', text: 'Sure! What date would you like instead?\n\nExamples: \"tomorrow\", \"next Monday\", \"15/05\"' };
    }

    if (intent.action === 'select_option' && intent.value) {
      num = parseInt(intent.value);
    }

    // AI returned a normalized time — use that for matching
    if (intent.action === 'provide_time' && intent.value) {
      const aiTimeParsed = parseNaturalDate(intent.value);
      if (aiTimeParsed.timePreference) {
        const match = findClosestSlot(available, aiTimeParsed.timePreference, timezone);
        if (match) {
          state.selectedSlot = { start: match.start.toISOString(), end: match.end.toISOString() };

          if (!isValidName(state.customerName)) {
            state.step = 'ASK_NAME';
            await setState(redis, chatId, state);
            return {
              type: 'text',
              text: `Closest available slot:\n\n📅 *${formatDate(dateObj, timezone)}*\n🕐 *${formatTime(match.start, timezone)} - ${formatTime(match.end, timezone)}*\n\n✍️ Please share your *name* for the appointment:`,
            };
          }

          state.step = 'CONFIRM';
          await setState(redis, chatId, state);
          return {
            type: 'buttons',
            body: `Closest available slot:\n\n📅 *${formatDate(dateObj, timezone)}*\n🕐 *${formatTime(match.start, timezone)} - ${formatTime(match.end, timezone)}*\n👤 *${state.customerName}*`,
            buttons: [
              { id: 'yes', text: '✅ Confirm' },
              { id: 'no', text: '❌ Change' },
            ],
          };
        }
        return { type: 'text', text: 'That time isn\'t available. Please choose from the listed slots or try another time.' };
      }
    }
  } // end AI block

  if (!isNaN(num) && num >= 1 && num <= available.length) {
    const selected = available[num - 1];
    state.selectedSlot = { start: selected.start.toISOString(), end: selected.end.toISOString() };

    try {
      const reservation = await reserveSlot(redis, selected.start, selected.end, phoneNumber);
      if (reservation.reserved) {
        state.reservationKey = reservation.key;
      }
    } catch { /* proceed without reservation */ }

    // Always ask for name if not already provided in this booking session
    if (!isValidName(state.customerName)) {
      state.step = 'ASK_NAME';
      await setState(redis, chatId, state);
      return {
        type: 'text',
        text: `You selected:\n\n📅 *${formatDate(dateObj, timezone)}*\n🕐 *${formatTime(selected.start, timezone)} - ${formatTime(selected.end, timezone)}*\n\n✍️ Please share your *name* for the appointment:`,
      };
    }

    // Name already collected in this session — go to confirm
    state.step = 'CONFIRM';
    await setState(redis, chatId, state);
    return {
      type: 'buttons',
      body: `You selected:\n\n📅 *${formatDate(dateObj, timezone)}*\n🕐 *${formatTime(selected.start, timezone)} - ${formatTime(selected.end, timezone)}*\n👤 *${state.customerName}*`,
      buttons: [
        { id: 'yes', text: '✅ Confirm' },
        { id: 'no', text: '❌ Change Slot' },
      ],
      footer: 'Tap to confirm your appointment',
    };
  }

  // Try time-based match (direct text — fallback for when AI wasn't called)
  const parsed = parseNaturalDate(text);
  if (parsed.timePreference) {
    const match = findClosestSlot(available, parsed.timePreference, timezone);
    if (match) {
      state.selectedSlot = { start: match.start.toISOString(), end: match.end.toISOString() };

      if (!isValidName(state.customerName)) {
        state.step = 'ASK_NAME';
        await setState(redis, chatId, state);
        return {
          type: 'text',
          text: `Closest available slot:\n\n📅 *${formatDate(dateObj, timezone)}*\n🕐 *${formatTime(match.start, timezone)} - ${formatTime(match.end, timezone)}*\n\n✍️ Please share your *name* for the appointment:`,
        };
      }

      state.step = 'CONFIRM';
      await setState(redis, chatId, state);
      return {
        type: 'buttons',
        body: `Closest available slot:\n\n📅 *${formatDate(dateObj, timezone)}*\n🕐 *${formatTime(match.start, timezone)} - ${formatTime(match.end, timezone)}*\n👤 *${state.customerName}*`,
        buttons: [
          { id: 'yes', text: '✅ Confirm' },
          { id: 'no', text: '❌ Change' },
        ],
      };
    }
    return { type: 'text', text: 'That time isn\'t available. Please choose from the listed slots or try another time.' };
  }

  // Track failed attempts — offer exit after 3 failures
  state.failedAttempts = (state.failedAttempts || 0) + 1;
  await setState(redis, chatId, state);

  if (state.failedAttempts >= 3) {
    if (state.reservationKey) await releaseReservation(redis, state.reservationKey);
    await clearState(redis, chatId);
    return { type: 'text', text: 'It seems like we\'re having trouble understanding. I\'ve exited the booking flow.\n\nYou can say *"book appointment"* to start again anytime. 🙏' };
  }

  return { type: 'text', text: 'I didn\'t understand your selection. Please reply with a slot number (e.g., "1") or a time (e.g., "3 PM").\n\n_Type "cancel" to exit._' };
}

async function handleNameCollection(
  chatId: string,
  text: string,
  state: BookingConversationState,
  redis: Redis,
): Promise<BookingResponse> {
  const name = text.trim();

  // Validate using the shared helper
  if (!isValidName(name)) {
    return { type: 'text', text: '✍️ Please enter a valid name (e.g., "Arjun", "Priya Sharma"):' };
  }

  state.customerName = name;
  state.step = 'CONFIRM';
  await setState(redis, chatId, state);

  // Also update the chat record with the name
  try {
    await prisma.chat.update({
      where: { id: chatId },
      data: { customerName: name },
    });
  } catch { /* non-critical */ }

  const settings = await prisma.bookingSettings.findUnique({ where: { id: 'default' } });
  const timezone = await getBusinessTimezone();
  const slot = state.selectedSlot!;

  return {
    type: 'buttons',
    body: `Please confirm your appointment:\n\n📅 *${formatDate(new Date(slot.start), timezone)}*\n🕐 *${formatTime(new Date(slot.start), timezone)} - ${formatTime(new Date(slot.end), timezone)}*\n👤 *${name}*`,
    buttons: [
      { id: 'yes', text: '✅ Confirm' },
      { id: 'no', text: '❌ Change' },
    ],
    footer: 'Tap to confirm your appointment',
  };
}

async function handleConfirmation(
  chatId: string,
  phoneNumber: string,
  text: string,
  state: BookingConversationState,
  redis: Redis,
  customerName: string | null,
): Promise<BookingResponse> {
  const lowered = text.toLowerCase().trim();

  // Fast deterministic path for obvious confirm/deny
  let action: 'confirm' | 'deny' | 'cancel_flow' | null = null;
  if (/^(1|yes|y|ha|haan|ok|sure|confirm|book|ji|theek|done)$/i.test(lowered)) {
    action = 'confirm';
  } else if (/^(2|no|n|nahi|naa|change|different|nope)$/i.test(lowered)) {
    action = 'deny';
  } else if (/\b(show|dekha|dikhao|dikha|batao|all|sab|other|aur|sabhi|more).*(slot|time|option|available|opening)\b/i.test(lowered)) {
    action = 'deny'; // "show other slots" → go back to slot list
  } else if (/^(cancel|nevermind|leave|exit|quit|chhodo)$/i.test(lowered)) {
    action = 'cancel_flow';
  }

  // If ambiguous, use AI
  if (!action) {
    const intent = await parseBookingIntent('CONFIRM', text);
    action = intent.action === 'confirm' || intent.action === 'deny' || intent.action === 'cancel_flow'
      ? intent.action : null;
  }

  if (action === 'cancel_flow') {
    if (state.reservationKey) await releaseReservation(redis, state.reservationKey);
    await clearState(redis, chatId);
    return null as any;
  }

  if (action === 'confirm') {
    if (!state.selectedSlot) {
      await clearState(redis, chatId);
      return { type: 'text', text: 'Something went wrong. Let\'s start over — would you like to book an appointment?' };
    }

    const name = state.customerName || 'Customer';

    // Resolve phone through Contact identity
    let realPhone = phoneNumber.replace(/\D/g, '');
    let displayPhone = realPhone;
    let contactId: string | undefined;

    try {
      const chatRecord = await prisma.chat.findUnique({ where: { id: chatId } });
      if (chatRecord?.contactId) {
        contactId = chatRecord.contactId;
        const { IdentityService } = await import('../identity/identity-service.js');
        const identityService = new IdentityService();
        realPhone = await identityService.getBestPhone(chatRecord.contactId);
        displayPhone = await identityService.getDisplayPhone(chatRecord.contactId);
      } else if (chatRecord?.resolvedPhoneNumber) {
        realPhone = chatRecord.resolvedPhoneNumber;
        displayPhone = realPhone;
      } else if (chatRecord?.remoteJid?.endsWith('@s.whatsapp.net')) {
        realPhone = chatRecord.remoteJid.split('@')[0];
        displayPhone = realPhone;
      }
    } catch { /* use what we have */ }

    const result = await engine.createAppointment({
      customerName: name,
      phoneNumber: realPhone,
      startTimeUtc: new Date(state.selectedSlot.start),
      endTimeUtc: new Date(state.selectedSlot.end),
      createdBy: 'customer',
    }, redis);

    if (!result.success) {
      await clearState(redis, chatId);
      return { type: 'text', text: `❌ ${result.error}\n\nWould you like to try a different slot?` };
    }

    // Link Appointment to Contact
    if (contactId) {
      try {
        await prisma.appointment.update({
          where: { id: result.appointment.id },
          data: { contactId },
        });
      } catch { /* non-critical */ }
    }

    try {
      const calendarQueue = getCalendarSyncQueue();
      await calendarQueue.add('sync', { action: 'CREATE', appointmentId: result.appointment.id });
    } catch { /* non-critical */ }
    try {
      await scheduleReminders(result.appointment.id);
    } catch { /* non-critical */ }

    // Notify admin immediately
    try {
      const { getWhatsAppClient } = await import('../../infra/service-registry.js');
      const waClient = getWhatsAppClient();
      if (waClient && waClient.isReady()) {
        const sock = waClient.getSocket();
        const settingsForAdmin = await prisma.bookingSettings.findUnique({ where: { id: 'default' } });
        const adminPhone = process.env.ADMIN_WHATSAPP_NUMBER || settingsForAdmin?.adminWhatsappNumber;
        if (sock && adminPhone) {
          let adminJid = adminPhone;
          if (adminJid.length === 10 && /^\d+$/.test(adminJid)) adminJid = `91${adminJid}`;
          const tz = await getBusinessTimezone();
          const msg = `🚨 *New Booking Alert!*\n\n*${name}* just booked an appointment.\n\n📅 ${formatDate(new Date(state.selectedSlot!.start), tz)}\n🕐 ${formatTime(new Date(state.selectedSlot!.start), tz)} - ${formatTime(new Date(state.selectedSlot!.end), tz)}\n📞 ${displayPhone}\n📋 ID: ${result.appointment.shortId || result.appointment.id.slice(-6).toUpperCase()}`;
          await sock.sendMessage(`${adminJid}@s.whatsapp.net`, { text: msg });
        }
      }
    } catch (err) {
      log.warn({ err, chatId }, 'Failed to send admin booking notification — appointment still created');
    }

    if (state.reservationKey) {
      await releaseReservation(redis, state.reservationKey);
    }

    await clearState(redis, chatId);

    const settings2 = await prisma.bookingSettings.findUnique({ where: { id: 'default' } });
    const timezone = await getBusinessTimezone();
    const statusMsg = result.appointment.status === 'PENDING'
      ? '\n\n⏳ Your appointment is pending confirmation from our team.'
      : '';

    return {
      type: 'text',
      text: `✅ *Appointment Booked!*\n\n📅 ${formatDate(new Date(state.selectedSlot.start), timezone)}\n🕐 ${formatTime(new Date(state.selectedSlot.start), timezone)} - ${formatTime(new Date(state.selectedSlot.end), timezone)}\n📋 Booking ID: ${result.appointment.shortId || result.appointment.id.slice(-6).toUpperCase()}${statusMsg}\n\nYou'll receive a reminder before your appointment. 🙏`,
    };
  }

  if (action === 'deny') {
    if (state.reservationKey) {
      await releaseReservation(redis, state.reservationKey);
    }
    state.step = 'ASK_TIME';
    state.selectedSlot = undefined;
    state.reservationKey = undefined;
    await setState(redis, chatId, state);

    // Re-show the full slot list instead of a vague message
    if (state.preferredDate) {
      try {
        const settings = await prisma.bookingSettings.findUnique({ where: { id: 'default' } });
        const tz = await getBusinessTimezone();
        const dateObj = parseDateInTz(state.preferredDate, tz);

        let googleEvents: { start: Date; end: Date }[] = [];
        try {
          const dayEnd = addDaysInTz(dateObj, 1, tz);
          googleEvents = await gcal.getCalendarEvents(dateObj, dayEnd);
        } catch { /* proceed without */ }

        const slots = await engine.getAvailableSlots(dateObj, tz, googleEvents);
        const available = slots.filter(s => s.available);

        if (available.length > 0) {
          const slotRows = available.slice(0, 10).map((s, i) => ({
            id: `slot_${i + 1}`,
            title: `${formatTime(s.start, tz)} - ${formatTime(s.end, tz)}`,
            description: `Slot ${i + 1}`,
          }));

          return {
            type: 'list',
            body: `No problem! Here are all available slots on *${formatDate(dateObj, tz)}*:\n\nPick a different slot, or say "different date" to change the day.`,
            buttonText: '🕐 View All Slots',
            sections: [{ title: 'Available Slots', rows: slotRows }],
            footer: available.length > 10 ? `${available.length - 10} more slots available` : undefined,
          };
        }
      } catch { /* fall through to text fallback */ }
    }

    return { type: 'text', text: 'No problem! Please type a time (e.g., "3 PM") or say "different date" to pick another day.' };
  }

  return {
    type: 'buttons',
    body: 'Would you like to confirm this appointment?',
    buttons: [
      { id: 'yes', text: '✅ Yes, Confirm' },
      { id: 'no', text: '❌ No, Change' },
    ],
  };
}

// ============================
// Cancel / Reschedule / View
// ============================

async function handleCancelRequest(
  chatId: string,
  phoneNumber: string,
  redis: Redis,
): Promise<BookingResponse> {
  // Resolve contact for reliable appointment lookup
  const { contactId, displayPhone } = await resolveContactForChat(chatId, phoneNumber);
  const appointments = await engine.getCustomerAppointmentsByContact(contactId, phoneNumber.replace(/\D/g, ''));
  if (appointments.length === 0) {
    return { type: 'text', text: 'You don\'t have any upcoming appointments to cancel.' };
  }

  if (appointments.length === 1) {
    const apt = appointments[0];
    const settings = await prisma.bookingSettings.findUnique({ where: { id: 'default' } });
    const tz = await getBusinessTimezone();

    const result = await engine.cancelAppointment(apt.id, 'customer');
    if (result.success) {
      await cancelReminders(apt.id);
      
      // Notify admin of cancellation
      try {
        const { getWhatsAppClient } = await import('../../infra/service-registry.js');
        const waClient = getWhatsAppClient();
        if (waClient && waClient.isReady()) {
          const sock = waClient.getSocket();
          const adminPhone = process.env.ADMIN_WHATSAPP_NUMBER || settings?.adminWhatsappNumber;
          if (sock && adminPhone) {
            let adminJid = adminPhone;
            if (adminJid.length === 10 && /^\d+$/.test(adminJid)) adminJid = `91${adminJid}`;
            const msg = `🚨 *Cancellation Alert!*\n\nAn appointment was cancelled by the customer.\n\n📅 ${formatDate(apt.startTimeUtc, tz)}\n🕐 ${formatTime(apt.startTimeUtc, tz)}\n📞 ${displayPhone}\n📋 ID: ${apt.shortId || apt.id.slice(-6).toUpperCase()}`;
            await sock.sendMessage(`${adminJid}@s.whatsapp.net`, { text: msg });
          }
        }
      } catch (err) {
        log.error({ err }, 'Failed to send admin cancellation notification');
      }

      return { type: 'text', text: `Your appointment on ${formatDate(apt.startTimeUtc, tz)} at ${formatTime(apt.startTimeUtc, tz)} has been cancelled. ✅` };
    }
    return { type: 'text', text: `Unable to cancel: ${result.error}` };
  }

  const settings = await prisma.bookingSettings.findUnique({ where: { id: 'default' } });
  const tz = await getBusinessTimezone();
  const list = appointments
    .map((a, i) => `${i + 1}. ${formatDate(a.startTimeUtc, tz)} at ${formatTime(a.startTimeUtc, tz)}`)
    .join('\n');

  const apt = appointments[0];
  const result = await engine.cancelAppointment(apt.id, 'customer');
  if (result.success) {
    await cancelReminders(apt.id);

    // Notify admin of cancellation
    try {
      const { getWhatsAppClient } = await import('../../infra/service-registry.js');
      const waClient = getWhatsAppClient();
      if (waClient && waClient.isReady()) {
        const sock = waClient.getSocket();
        const adminPhone = process.env.ADMIN_WHATSAPP_NUMBER || settings?.adminWhatsappNumber;
        if (sock && adminPhone) {
          let adminJid = adminPhone;
          if (adminJid.length === 10 && /^\d+$/.test(adminJid)) adminJid = `91${adminJid}`;
          const msg = `🚨 *Cancellation Alert!*\n\nAn appointment was cancelled by the customer.\n\n📅 ${formatDate(apt.startTimeUtc, tz)}\n🕐 ${formatTime(apt.startTimeUtc, tz)}\n📞 ${displayPhone}\n📋 ID: ${apt.shortId || apt.id.slice(-6).toUpperCase()}`;
          await sock.sendMessage(`${adminJid}@s.whatsapp.net`, { text: msg });
        }
      }
    } catch (err) {
      log.error({ err }, 'Failed to send admin cancellation notification');
    }

    return { type: 'text', text: `Your next appointment on ${formatDate(apt.startTimeUtc, tz)} at ${formatTime(apt.startTimeUtc, tz)} has been cancelled. ✅\n\nYou have ${appointments.length - 1} other appointment(s):\n${list.split('\n').slice(1).join('\n')}` };
  }
  return { type: 'text', text: `Unable to cancel: ${result.error}` };
}

async function handleRescheduleStart(
  chatId: string,
  phoneNumber: string,
  redis: Redis,
): Promise<BookingResponse> {
  const { contactId } = await resolveContactForChat(chatId, phoneNumber);
  const appointments = await engine.getCustomerAppointmentsByContact(contactId, phoneNumber.replace(/\D/g, ''));
  if (appointments.length === 0) {
    return { type: 'text', text: 'You don\'t have any upcoming appointments to reschedule.' };
  }

  const apt = appointments[0];
  const settings = await prisma.bookingSettings.findUnique({ where: { id: 'default' } });
  const tz = await getBusinessTimezone();

  const state: BookingConversationState = {
    step: 'RESCHEDULE_DATE',
    appointmentId: apt.id,
  };
  await setState(redis, chatId, state);

  const now = new Date();
  const tomorrowDate = addDaysInTz(now, 1, tz);
  const dayAfterDate = addDaysInTz(now, 2, tz);
  const tomorrowParts = getDayPartsInTz(tomorrowDate, tz);
  const dayAfterParts = getDayPartsInTz(dayAfterDate, tz);

  return {
    type: 'buttons',
    body: `Let's reschedule your appointment on ${formatDate(apt.startTimeUtc, tz)} at ${formatTime(apt.startTimeUtc, tz)}.\n\nPick a new date or type your preferred date:`,
    buttons: [
      { id: 'tomorrow', text: `Tomorrow (${tomorrowParts.dayName})` },
      { id: 'day_after', text: `${dayAfterParts.dayName} (${dayAfterParts.day}/${dayAfterParts.month})` },
      { id: 'other_date', text: 'Other Date' },
    ],
    footer: 'You can also type: next Monday, 15/05, etc.',
  };
}

async function handleRescheduleDateSelection(
  chatId: string,
  text: string,
  state: BookingConversationState,
  redis: Redis,
  timezone: string,
): Promise<BookingResponse> {
  const trimmed = text.trim().toLowerCase();

  // Handle non-date inputs gracefully
  if (/^(yes|y|ha|haan|ok|sure|ji|theek|done|confirm)$/i.test(trimmed)) {
    return {
      type: 'text',
      text: 'Please pick a new date for your appointment.\n\nExamples: "tomorrow", "next Monday", "15/05"',
    };
  }

  // Cancel flow
  if (/^(cancel|nevermind|never mind|no|n|nahi|leave|exit|quit|chhodo)$/i.test(trimmed)) {
    await clearState(redis, chatId);
    return { type: 'text', text: 'No problem! Your appointment stays as is. 🙏' };
  }

  // Fast deterministic path for button picks
  let dateText: string | null = null;
  if (trimmed === '1' || trimmed === 'tomorrow') {
    dateText = 'tomorrow';
  } else if (trimmed === '2') {
    const d = addDaysInTz(new Date(), 2, timezone);
    const parts = getDayPartsInTz(d, timezone);
    dateText = `${parts.day}/${parts.month}/${parts.year}`;
  } else if (trimmed === '3' || trimmed === 'other' || trimmed === 'other date') {
    return { type: 'text', text: 'Please type your preferred date.\n\nExamples: "next Monday", "15/05", "this Friday"' };
  }

  // If not a simple pick, try AI intent parsing
  if (!dateText) {
    const intent = await parseBookingIntent('ASK_DATE', text);

    if (intent.action === 'cancel_flow') {
      await clearState(redis, chatId);
      return { type: 'text', text: 'No problem! Your appointment stays as is. 🙏' };
    }

    if (intent.action === 'select_option') {
      if (intent.value === '1') dateText = 'tomorrow';
      else if (intent.value === '2') {
        const d = addDaysInTz(new Date(), 2, timezone);
        const parts = getDayPartsInTz(d, timezone);
        dateText = `${parts.day}/${parts.month}/${parts.year}`;
      } else if (intent.value === '3') {
        return { type: 'text', text: 'Please type your preferred date.\n\nExamples: "next Monday", "15/05", "this Friday"' };
      }
    } else if (intent.action === 'provide_date' && intent.value) {
      dateText = intent.value;
    }

    // Final fallback — try raw text directly
    if (!dateText) dateText = text;
  }

  const parsed = parseNaturalDate(dateText, timezone);

  // AI fallback: if deterministic parser failed, ask AI to extract date
  if (!parsed.date) {
    const aiDate = await extractDateWithAI(text);
    if (aiDate) {
      const reParsed = parseNaturalDate(aiDate, timezone);
      if (reParsed.date) {
        parsed.date = reParsed.date;
        parsed.confidence = reParsed.confidence;
      }
    }
  }

  if (!parsed.date) {
    return { type: 'text', text: 'I couldn\'t understand that date. Please try again.\n\nExamples: "tomorrow", "next Monday", "20/05/2026"' };
  }

  if (isDateInPast(parsed.date, timezone)) {
    return { type: 'text', text: 'That date is in the past. Please choose a future date.' };
  }

  const settings = await prisma.bookingSettings.findUnique({ where: { id: 'default' } });
  const maxDays = settings?.maxDaysAhead || 30;
  const maxDate = addDaysInTz(new Date(), maxDays, timezone);
  if (parsed.date > maxDate) {
    return { type: 'text', text: `We can only accept bookings up to ${maxDays} days ahead. Please choose an earlier date.` };
  }

  let googleEvents: { start: Date; end: Date }[] = [];
  try {
    const dayEnd = addDaysInTz(parsed.date, 1, timezone);
    googleEvents = await gcal.getCalendarEvents(parsed.date, dayEnd);
  } catch { /* proceed */ }

  const slots = await engine.getAvailableSlots(parsed.date, timezone, googleEvents);
  const available = slots.filter(s => s.available);

  if (available.length === 0) {
    return { type: 'text', text: `No slots available on ${formatDate(parsed.date, timezone)}. Try another date?` };
  }

  // If time preference provided, auto-select closest
  if (parsed.timePreference) {
    const preferred = findClosestSlot(available, parsed.timePreference, timezone);
    if (preferred) {
      state.step = 'RESCHEDULE_TIME';
      state.preferredDate = formatDateInTz(parsed.date, timezone);
      state.selectedSlot = { start: preferred.start.toISOString(), end: preferred.end.toISOString() };
      await setState(redis, chatId, state);

      // Auto-proceed to reschedule with the closest slot
    }
  }

  state.step = 'RESCHEDULE_TIME';
  state.preferredDate = formatDateInTz(parsed.date, timezone);
  await setState(redis, chatId, state);

  const slotRows = available.slice(0, 10).map((s, i) => ({
    id: `slot_${i + 1}`,
    title: `${formatTime(s.start, timezone)} - ${formatTime(s.end, timezone)}`,
    description: `Slot ${i + 1}`,
  }));

  return {
    type: 'list',
    body: `📅 Available slots on *${formatDate(parsed.date, timezone)}*:\n\nSelect a time slot:`,
    buttonText: '🕐 Pick Slot',
    sections: [{ title: 'Available Slots', rows: slotRows }],
    footer: available.length > 10 ? `${available.length - 10} more slots available` : undefined,
  };
}

async function handleRescheduleTimeSelection(
  chatId: string,
  phoneNumber: string,
  text: string,
  state: BookingConversationState,
  redis: Redis,
  customerName: string | null,
): Promise<BookingResponse> {
  if (!state.preferredDate || !state.appointmentId) {
    await clearState(redis, chatId);
    return { type: 'text', text: 'Something went wrong. Let\'s start over.' };
  }

  const settings = await prisma.bookingSettings.findUnique({ where: { id: 'default' } });
  const timezone = await getBusinessTimezone();
  const dateObj = parseDateInTz(state.preferredDate, timezone);

  let googleEvents: { start: Date; end: Date }[] = [];
  try {
    const dayEnd = addDaysInTz(dateObj, 1, timezone);
    googleEvents = await gcal.getCalendarEvents(dateObj, dayEnd);
  } catch { /* proceed without */ }

  const slots = await engine.getAvailableSlots(dateObj, timezone, googleEvents);
  const available = slots.filter(s => s.available);

  // Fast path: plain number or slot_N
  let num = NaN;
  const trimmed = text.trim();
  const plainNum = parseInt(trimmed);
  const slotMatch = trimmed.match(/^slot_(\d+)$/);

  if (slotMatch) {
    num = parseInt(slotMatch[1]);
  } else if (!isNaN(plainNum) && trimmed === String(plainNum)) {
    num = plainNum;
  }

  // "show all slots" pattern
  const showAllPattern = /\b(show|dekha|dikhao|dikha|batao|all|sab|other|aur|sabhi|more).*(slot|time|option|available|opening)\b|\b(slot|time|option|available).*(show|dekha|dikhao|dikha|batao|all|sab|other|aur|sabhi|more)\b/i;
  if (isNaN(num) && showAllPattern.test(text)) {
    const slotRows = available.slice(0, 10).map((s, i) => ({
      id: `slot_${i + 1}`,
      title: `${formatTime(s.start, timezone)} - ${formatTime(s.end, timezone)}`,
      description: `Slot ${i + 1}`,
    }));

    return {
      type: 'list',
      body: `📅 Here are all available slots on *${formatDate(dateObj, timezone)}*\n\nSelect a time slot:`,
      buttonText: '🕐 View Slots',
      sections: [{ title: 'Available Slots', rows: slotRows }],
      footer: available.length > 10 ? `${available.length - 10} more slots available` : undefined,
    };
  }

  // "different date" pattern
  const changeDatePattern = /\b(different|another|other|change|dusri|alag)\s*(date|day|din|tarikh)\b/i;
  if (isNaN(num) && changeDatePattern.test(text)) {
    state.step = 'RESCHEDULE_DATE';
    state.preferredDate = undefined;
    state.selectedSlot = undefined;
    await setState(redis, chatId, state);
    return { type: 'text', text: 'Sure! What date would you like instead?\n\nExamples: "tomorrow", "next Monday", "15/05"' };
  }

  // Cancel
  if (isNaN(num) && /^(cancel|nevermind|never mind|no|n|nahi|leave|exit|quit|chhodo)$/i.test(trimmed.toLowerCase())) {
    await clearState(redis, chatId);
    return { type: 'text', text: 'No problem! Your appointment stays as is. 🙏' };
  }

  // If not a simple number, use AI
  if (isNaN(num)) {
    const intent = await parseBookingIntent('ASK_TIME', text);

    if (intent.action === 'cancel_flow') {
      await clearState(redis, chatId);
      return { type: 'text', text: 'No problem! Your appointment stays as is. 🙏' };
    }

    if (intent.action === 'show_slots') {
      const slotRows = available.slice(0, 10).map((s, i) => ({
        id: `slot_${i + 1}`,
        title: `${formatTime(s.start, timezone)} - ${formatTime(s.end, timezone)}`,
        description: `Slot ${i + 1}`,
      }));

      return {
        type: 'list',
        body: `📅 Here are all available slots on *${formatDate(dateObj, timezone)}*\n\nSelect a time slot:`,
        buttonText: '🕐 View Slots',
        sections: [{ title: 'Available Slots', rows: slotRows }],
        footer: available.length > 10 ? `${available.length - 10} more slots available` : undefined,
      };
    }

    if (intent.action === 'change_date') {
      state.step = 'RESCHEDULE_DATE';
      state.preferredDate = undefined;
      state.selectedSlot = undefined;
      await setState(redis, chatId, state);
      return { type: 'text', text: 'Sure! What date would you like instead?\n\nExamples: "tomorrow", "next Monday", "15/05"' };
    }

    if (intent.action === 'select_option' && intent.value) {
      num = parseInt(intent.value);
    }

    // AI returned a normalized time — use that for matching
    if (intent.action === 'provide_time' && intent.value) {
      const aiTimeParsed = parseNaturalDate(intent.value);
      if (aiTimeParsed.timePreference) {
        const match = findClosestSlot(available, aiTimeParsed.timePreference, timezone);
        if (match) {
          // Cancel old reminders before rescheduling
          await cancelReminders(state.appointmentId!);

          const result = await engine.rescheduleAppointment(
            state.appointmentId!,
            match.start,
            match.end,
            redis,
          );

          if (!result.success) {
            return { type: 'text', text: `Unable to reschedule: ${result.error}` };
          }

          try {
            await scheduleReminders(result.appointment.id);
            const calendarQueue = getCalendarSyncQueue();
            if (result.appointment.googleEventId) {
              await calendarQueue.add('sync', {
                action: 'UPDATE',
                appointmentId: result.appointment.id,
                googleEventId: result.appointment.googleEventId,
                data: { startTimeUtc: match.start, endTimeUtc: match.end, customerName: result.appointment.customerName },
              });
            } else {
              await calendarQueue.add('sync', { action: 'CREATE', appointmentId: result.appointment.id });
            }
          } catch (err) {
            log.warn({ err, appointmentId: state.appointmentId }, 'Failed to sync calendar/reminders after reschedule');
          }

          await clearState(redis, chatId);
          return {
            type: 'text',
            text: `✅ *Appointment Rescheduled!*\n\n📅 ${formatDate(match.start, timezone)}\n🕐 ${formatTime(match.start, timezone)} - ${formatTime(match.end, timezone)}\n📋 Booking ID: ${result.appointment.shortId || result.appointment.id.slice(-6).toUpperCase()}\n\nYou'll receive updated reminders. 🙏`,
          };
        }
        return { type: 'text', text: 'That time isn\'t available. Please choose from the listed slots or try another time.' };
      }
    }
  }

  if (!isNaN(num) && num >= 1 && num <= available.length) {
    const selected = available[num - 1];

    // Cancel old reminders before rescheduling
    await cancelReminders(state.appointmentId!);

    const result = await engine.rescheduleAppointment(
      state.appointmentId!,
      selected.start,
      selected.end,
      redis,
    );

    if (!result.success) {
      return { type: 'text', text: `Unable to reschedule: ${result.error}` };
    }

    try {
      await scheduleReminders(result.appointment.id);
      const calendarQueue = getCalendarSyncQueue();
      if (result.appointment.googleEventId) {
        await calendarQueue.add('sync', {
          action: 'UPDATE',
          appointmentId: result.appointment.id,
          googleEventId: result.appointment.googleEventId,
          data: {
            startTimeUtc: selected.start,
            endTimeUtc: selected.end,
            customerName: result.appointment.customerName,
          },
        });
      } else {
        await calendarQueue.add('sync', { action: 'CREATE', appointmentId: result.appointment.id });
      }
    } catch (err) {
      log.warn({ err, appointmentId: state.appointmentId }, 'Failed to sync calendar/reminders after reschedule');
    }

    // Notify admin of reschedule
    try {
      const { getWhatsAppClient } = await import('../../infra/service-registry.js');
      const waClient = getWhatsAppClient();
      if (waClient && waClient.isReady()) {
        const sock = waClient.getSocket();
        const settingsForAdmin = await prisma.bookingSettings.findUnique({ where: { id: 'default' } });
        const adminPhone = process.env.ADMIN_WHATSAPP_NUMBER || settingsForAdmin?.adminWhatsappNumber;
        if (sock && adminPhone) {
          let adminJid = adminPhone;
          if (adminJid.length === 10 && /^\d+$/.test(adminJid)) adminJid = `91${adminJid}`;
          const msg = `🚨 *Reschedule Alert!*\n\n*${result.appointment.customerName}* rescheduled their appointment.\n\n📅 ${formatDate(selected.start, timezone)}\n🕐 ${formatTime(selected.start, timezone)} - ${formatTime(selected.end, timezone)}\n📋 ID: ${result.appointment.shortId || result.appointment.id.slice(-6).toUpperCase()}`;
          await sock.sendMessage(`${adminJid}@s.whatsapp.net`, { text: msg });
        }
      }
    } catch (err) {
      log.warn({ err, appointmentId: state.appointmentId }, 'Failed to send admin reschedule notification');
    }

    await clearState(redis, chatId);

    return {
      type: 'text',
      text: `✅ *Appointment Rescheduled!*\n\n📅 ${formatDate(selected.start, timezone)}\n🕐 ${formatTime(selected.start, timezone)} - ${formatTime(selected.end, timezone)}\n📋 Booking ID: ${result.appointment.shortId || result.appointment.id.slice(-6).toUpperCase()}\n\nYou'll receive updated reminders. 🙏`,
    };
  }

  // Try time-based match (fallback for when AI wasn't called)
  const parsed = parseNaturalDate(text);
  if (parsed.timePreference) {
    const match = findClosestSlot(available, parsed.timePreference, timezone);
    if (match) {
      // Cancel old reminders before rescheduling
      await cancelReminders(state.appointmentId!);

      const result = await engine.rescheduleAppointment(
        state.appointmentId!,
        match.start,
        match.end,
        redis,
      );

      if (!result.success) {
        return { type: 'text', text: `Unable to reschedule: ${result.error}` };
      }

      try {
        await scheduleReminders(result.appointment.id);
        const calendarQueue = getCalendarSyncQueue();
        if (result.appointment.googleEventId) {
          await calendarQueue.add('sync', {
            action: 'UPDATE',
            appointmentId: result.appointment.id,
            googleEventId: result.appointment.googleEventId,
            data: { startTimeUtc: match.start, endTimeUtc: match.end, customerName: result.appointment.customerName },
          });
        } else {
          await calendarQueue.add('sync', { action: 'CREATE', appointmentId: result.appointment.id });
        }
      } catch (err) {
        log.warn({ err, appointmentId: state.appointmentId }, 'Failed to sync calendar/reminders after reschedule');
      }

      // Notify admin
      try {
        const { getWhatsAppClient } = await import('../../infra/service-registry.js');
        const waClient = getWhatsAppClient();
        if (waClient && waClient.isReady()) {
          const sock = waClient.getSocket();
          const settingsForAdmin = await prisma.bookingSettings.findUnique({ where: { id: 'default' } });
          const adminPhone = process.env.ADMIN_WHATSAPP_NUMBER || settingsForAdmin?.adminWhatsappNumber;
          if (sock && adminPhone) {
            let adminJid = adminPhone;
            if (adminJid.length === 10 && /^\d+$/.test(adminJid)) adminJid = `91${adminJid}`;
            const msg = `🚨 *Reschedule Alert!*\n\n*${result.appointment.customerName}* rescheduled their appointment.\n\n📅 ${formatDate(match.start, timezone)}\n🕐 ${formatTime(match.start, timezone)} - ${formatTime(match.end, timezone)}\n📋 ID: ${result.appointment.shortId || result.appointment.id.slice(-6).toUpperCase()}`;
            await sock.sendMessage(`${adminJid}@s.whatsapp.net`, { text: msg });
          }
        }
      } catch (err) {
        log.warn({ err, appointmentId: state.appointmentId }, 'Failed to send admin reschedule notification');
      }

      await clearState(redis, chatId);

      return {
        type: 'text',
        text: `✅ *Appointment Rescheduled!*\n\n📅 ${formatDate(match.start, timezone)}\n🕐 ${formatTime(match.start, timezone)} - ${formatTime(match.end, timezone)}\n📋 Booking ID: ${result.appointment.shortId || result.appointment.id.slice(-6).toUpperCase()}\n\nYou'll receive updated reminders. 🙏`,
      };
    }
    return { type: 'text', text: 'That time isn\'t available. Please choose from the listed slots or try another time.' };
  }

  // Fix #8: Track failed attempts — offer exit after 3 failures
  state.failedAttempts = (state.failedAttempts || 0) + 1;
  await setState(redis, chatId, state);

  if (state.failedAttempts >= 3) {
    await clearState(redis, chatId);
    return { type: 'text', text: 'It seems like we\'re having trouble understanding. I\'ve exited the booking flow.\n\nYou can say *"book appointment"* to start again anytime. 🙏' };
  }

  return { type: 'text', text: 'I didn\'t understand your selection. Please reply with a slot number (e.g., "1") or a time (e.g., "3 PM").\n\n_Type "cancel" to exit._' };
}

async function handleViewAppointments(chatId: string, phoneNumber: string): Promise<BookingResponse> {
  const { contactId } = await resolveContactForChat(chatId, phoneNumber);
  const appointments = await engine.getCustomerAppointmentsByContact(contactId, phoneNumber.replace(/\D/g, ''));
  if (appointments.length === 0) {
    return { type: 'text', text: 'You don\'t have any upcoming appointments.\n\nWould you like to book one?' };
  }

  const settings = await prisma.bookingSettings.findUnique({ where: { id: 'default' } });
  const tz = await getBusinessTimezone();

  const list = appointments
    .map((a: any, i: number) => `${i + 1}. 📅 ${formatDate(a.startTimeUtc, tz)} at ${formatTime(a.startTimeUtc, tz)} — *${a.status}* (ID: ${a.shortId || a.id.slice(-6).toUpperCase()})`)
    .join('\n');

  return { type: 'text', text: `📋 *Your Upcoming Appointments:*\n\n${list}\n\nTo cancel or reschedule, just let me know!` };
}

// ============================
// Formatting Helpers
// ============================

function formatDate(date: Date, timezone: string): string {
  return formatDisplayDateInTz(date, timezone);
}

function formatTime(date: Date, timezone: string): string {
  return formatTimeInTz(date, timezone);
}

function findClosestSlot(
  available: TimeSlot[],
  preference: { hour: number; minute: number },
  timezone: string,
): TimeSlot | null {
  if (available.length === 0) return null;

  const prefMinutes = preference.hour * 60 + preference.minute;

  let closest = available[0];
  let closestDiff = Infinity;

  for (const slot of available) {
    const { hour, minute } = getTimePartsInTz(slot.start, timezone);
    const slotMinutes = hour * 60 + minute;

    const diff = Math.abs(slotMinutes - prefMinutes);
    if (diff < closestDiff) {
      closestDiff = diff;
      closest = slot;
    }
  }

  return closest;
}
