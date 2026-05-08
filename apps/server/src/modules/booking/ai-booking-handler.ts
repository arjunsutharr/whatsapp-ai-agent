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
import { prisma } from '@repo/database';
import * as engine from './scheduling-engine.js';
import { parseNaturalDate } from './date-parser.js';
import * as gcal from './google-calendar.js';
import { getCalendarSyncQueue } from './queues.js';
import { scheduleReminders } from './reminder-scheduler.js';
import { cancelReminders } from './reminder-scheduler.js';
import { reserveSlot, releaseReservation } from './scheduling-engine.js';
import type { BookingConversationState, TimeSlot, BookingResponse } from './types.js';
import { parseBookingIntent } from './booking-intent-parser.js';
import { createModuleLogger } from '../../infra/logger.js';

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

  // Cancel intent at any point
  if (/\b(cancel|nevermind|never mind|nahi|nahi chahiye|chhodo|leave it)\b/.test(lowered)) {
    const state = await getState(redis, chatId);
    if (state?.reservationKey) {
      await releaseReservation(redis, state.reservationKey);
    }
    await clearState(redis, chatId);

    // Check if they want to cancel an existing appointment
    if (/\b(cancel.*appointment|appointment.*cancel|booking.*cancel|cancel.*booking)\b/.test(lowered)) {
      return handleCancelRequest(chatId, phoneNumber, redis);
    }

    return { type: 'text', text: 'No problem! Let me know if you need anything else. 🙏' };
  }

  // Get or initialize state
  let state = await getState(redis, chatId);

  // If user sends a greeting or unrelated message while in a booking flow, exit booking
  if (state && /^(hi|hello|hey|hii|hiii|namaste|namaskar|hola|good morning|good afternoon|good evening|thanks|thank you|ok|okay|bye|tata)$/i.test(lowered)) {
    if (state.reservationKey) {
      await releaseReservation(redis, state.reservationKey);
    }
    await clearState(redis, chatId);
    return null as any; // Signal pipeline to fall through to normal AI
  }

  // Check for cancel existing appointment
  if (!state && /\b(cancel.*appointment|appointment.*cancel|booking.*cancel|cancel.*booking|mera appointment cancel)\b/.test(lowered)) {
    return handleCancelRequest(chatId, phoneNumber, redis);
  }

  // Check for reschedule
  if (!state && /\b(reschedule|change.*time|change.*appointment|time change|rebook)\b/.test(lowered)) {
    return handleRescheduleStart(chatId, phoneNumber, redis);
  }

  // Check for view appointments
  if (!state && /\b(my appointment|mera appointment|my booking|appointments|upcoming)\b/.test(lowered)) {
    return handleViewAppointments(phoneNumber);
  }

  if (!state) {
    // Fresh booking flow
    state = { step: 'ASK_DATE', customerName: customerName || undefined };
    await setState(redis, chatId, state);

    // Compute quick-date buttons
    const today = new Date();
    const tomorrow = new Date(today); tomorrow.setDate(today.getDate() + 1);
    const dayAfter = new Date(today); dayAfter.setDate(today.getDate() + 2);
    const dayNames = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];

    return {
      type: 'buttons',
      body: '📅 I\'d love to help you book an appointment!\n\nPick a date or type your preferred date:',
      buttons: [
        { id: 'tomorrow', text: `Tomorrow (${dayNames[tomorrow.getDay()]})` },
        { id: 'day_after', text: `${dayNames[dayAfter.getDay()]} (${dayAfter.getDate()}/${dayAfter.getMonth()+1})` },
        { id: 'other_date', text: 'Other Date' },
      ],
      footer: 'You can also type: next Monday, 15/05, etc.',
    };
  }

  // Route based on step
  switch (state.step) {
    case 'ASK_DATE':
      return handleDateSelection(chatId, text, state, redis, settings?.businessTimezone || 'Asia/Kolkata');

    case 'ASK_TIME':
      return handleTimeSelection(chatId, phoneNumber, text, state, redis, customerName);

    case 'ASK_NAME':
      return handleNameCollection(chatId, text, state, redis);

    case 'CONFIRM':
      return handleConfirmation(chatId, phoneNumber, text, state, redis, customerName);

    case 'RESCHEDULE_DATE':
      return handleRescheduleDateSelection(chatId, text, state, redis, settings?.businessTimezone || 'Asia/Kolkata');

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
): Promise<BookingResponse> {
  const trimmed = text.trim().toLowerCase();

  // Fast deterministic path for obvious inputs (no AI call needed)
  let dateText: string | null = null;
  if (trimmed === '1' || trimmed === 'tomorrow') {
    dateText = 'tomorrow';
  } else if (trimmed === '2') {
    const d = new Date(); d.setDate(d.getDate() + 2);
    dateText = `${d.getDate()}/${d.getMonth()+1}/${d.getFullYear()}`;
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
        const d = new Date(); d.setDate(d.getDate() + 2);
        dateText = `${d.getDate()}/${d.getMonth()+1}/${d.getFullYear()}`;
      } else if (intent.value === '3') {
        return { type: 'text', text: 'Please type your preferred date.\n\nExamples: "next Monday", "15/05", "this Friday"' };
      }
    } else if (intent.action === 'provide_date' && intent.value) {
      dateText = intent.value;
    }

    // Final fallback — try raw text directly
    if (!dateText) dateText = text;
  }

  const parsed = parseNaturalDate(dateText);

  if (!parsed.date) {
    return { type: 'text', text: 'I couldn\'t understand that date. Could you try again?\n\nExamples: "tomorrow", "next Monday", "20/05/2026"' };
  }

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  if (parsed.date < today) {
    return { type: 'text', text: 'That date is in the past. Please choose a future date.' };
  }

  const settings = await prisma.bookingSettings.findUnique({ where: { id: 'default' } });
  const maxDays = settings?.maxDaysAhead || 30;
  const maxDate = new Date(today);
  maxDate.setDate(maxDate.getDate() + maxDays);
  if (parsed.date > maxDate) {
    return { type: 'text', text: `We can only accept bookings up to ${maxDays} days ahead. Please choose an earlier date.` };
  }

  let googleEvents: { start: Date; end: Date }[] = [];
  try {
    const dayEnd = new Date(parsed.date);
    dayEnd.setDate(dayEnd.getDate() + 1);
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
      state.preferredDate = parsed.date.toISOString().split('T')[0];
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
  state.preferredDate = parsed.date.toISOString().split('T')[0];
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
  const timezone = settings?.businessTimezone || 'Asia/Kolkata';
  const dateObj = new Date(state.preferredDate + 'T00:00:00');

  let googleEvents: { start: Date; end: Date }[] = [];
  try {
    const dayEnd = new Date(dateObj);
    dayEnd.setDate(dayEnd.getDate() + 1);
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

  // If not a simple number, use AI
  if (isNaN(num)) {
    const intent = await parseBookingIntent('ASK_TIME', text);

    if (intent.action === 'cancel_flow') {
      if (state.reservationKey) await releaseReservation(redis, state.reservationKey);
      await clearState(redis, chatId);
      return null as any;
    }

    if (intent.action === 'select_option' && intent.value) {
      num = parseInt(intent.value);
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

    // Ask for name if not already known
    if (!customerName && !state.customerName) {
      state.step = 'ASK_NAME';
      await setState(redis, chatId, state);
      return {
        type: 'text',
        text: `You selected:\n\n📅 *${formatDate(dateObj, timezone)}*\n🕐 *${formatTime(selected.start, timezone)} - ${formatTime(selected.end, timezone)}*\n\n✍️ Please share your *name* for the appointment:`,
      };
    }

    // Name already known — go to confirm
    state.step = 'CONFIRM';
    await setState(redis, chatId, state);
    return {
      type: 'buttons',
      body: `You selected:\n\n📅 *${formatDate(dateObj, timezone)}*\n🕐 *${formatTime(selected.start, timezone)} - ${formatTime(selected.end, timezone)}*\n👤 *${customerName || state.customerName}*`,
      buttons: [
        { id: 'yes', text: '✅ Confirm' },
        { id: 'no', text: '❌ Change Slot' },
      ],
      footer: 'Tap to confirm your appointment',
    };
  }

  // Try time-based match (direct text)
  const timeText = text;
  const parsed = parseNaturalDate(timeText);
  if (parsed.timePreference) {
    const match = findClosestSlot(available, parsed.timePreference, timezone);
    if (match) {
      state.selectedSlot = { start: match.start.toISOString(), end: match.end.toISOString() };

      if (!customerName && !state.customerName) {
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
        body: `Closest available slot:\n\n📅 *${formatDate(dateObj, timezone)}*\n🕐 *${formatTime(match.start, timezone)} - ${formatTime(match.end, timezone)}*\n👤 *${customerName || state.customerName}*`,
        buttons: [
          { id: 'yes', text: '✅ Confirm' },
          { id: 'no', text: '❌ Change' },
        ],
      };
    }
    return { type: 'text', text: 'That time isn\'t available. Please choose from the listed slots or try another time.' };
  }

  return { type: 'text', text: 'I didn\'t understand your selection. Please reply with a slot number (e.g., "1") or a time (e.g., "3 PM").' };
}

async function handleNameCollection(
  chatId: string,
  text: string,
  state: BookingConversationState,
  redis: Redis,
): Promise<BookingResponse> {
  const name = text.trim();

  // Validate — name should be at least 2 chars and not a number
  if (name.length < 2 || /^\d+$/.test(name)) {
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
  const timezone = settings?.businessTimezone || 'Asia/Kolkata';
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

    const name = customerName || state.customerName || 'Customer';

    // Resolve real phone — chat.phoneNumber might be a WhatsApp LID
    let realPhone = phoneNumber.replace(/\D/g, '');
    if (realPhone.length > 13) {
      // Likely a LID — try to get the real number from chat record
      try {
        const chatRecord = await prisma.chat.findUnique({ where: { id: chatId } });
        if (chatRecord?.remoteJid?.endsWith('@s.whatsapp.net')) {
          realPhone = chatRecord.remoteJid.split('@')[0];
        }
      } catch { /* use what we have */ }
    }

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

    try {
      const calendarQueue = getCalendarSyncQueue();
      await calendarQueue.add('sync', { action: 'CREATE', appointmentId: result.appointment.id });
    } catch { /* non-critical */ }
    try {
      await scheduleReminders(result.appointment.id);
    } catch { /* non-critical */ }

    if (state.reservationKey) {
      await releaseReservation(redis, state.reservationKey);
    }

    await clearState(redis, chatId);

    const settings2 = await prisma.bookingSettings.findUnique({ where: { id: 'default' } });
    const timezone = settings2?.businessTimezone || 'Asia/Kolkata';
    const statusMsg = result.appointment.status === 'PENDING'
      ? '\n\n⏳ Your appointment is pending confirmation from our team.'
      : '';

    return {
      type: 'text',
      text: `✅ *Appointment Booked!*\n\n📅 ${formatDate(new Date(state.selectedSlot.start), timezone)}\n🕐 ${formatTime(new Date(state.selectedSlot.start), timezone)} - ${formatTime(new Date(state.selectedSlot.end), timezone)}\n📋 Booking ID: ${result.appointment.id.slice(-6).toUpperCase()}${statusMsg}\n\nYou'll receive a reminder before your appointment. 🙏`,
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
    return { type: 'text', text: 'No problem! Please choose a different slot or say "different date" to pick another day.' };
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
  const appointments = await engine.getCustomerAppointments(phoneNumber.replace(/\D/g, ''));
  if (appointments.length === 0) {
    return { type: 'text', text: 'You don\'t have any upcoming appointments to cancel.' };
  }

  if (appointments.length === 1) {
    const apt = appointments[0];
    const settings = await prisma.bookingSettings.findUnique({ where: { id: 'default' } });
    const tz = settings?.businessTimezone || 'Asia/Kolkata';

    const result = await engine.cancelAppointment(apt.id, 'customer');
    if (result.success) {
      await cancelReminders(apt.id);
      return { type: 'text', text: `Your appointment on ${formatDate(apt.startTimeUtc, tz)} at ${formatTime(apt.startTimeUtc, tz)} has been cancelled. ✅` };
    }
    return { type: 'text', text: `Unable to cancel: ${result.error}` };
  }

  const settings = await prisma.bookingSettings.findUnique({ where: { id: 'default' } });
  const tz = settings?.businessTimezone || 'Asia/Kolkata';
  const list = appointments
    .map((a, i) => `${i + 1}. ${formatDate(a.startTimeUtc, tz)} at ${formatTime(a.startTimeUtc, tz)}`)
    .join('\n');

  const apt = appointments[0];
  const result = await engine.cancelAppointment(apt.id, 'customer');
  if (result.success) {
    await cancelReminders(apt.id);
    return { type: 'text', text: `Your next appointment on ${formatDate(apt.startTimeUtc, tz)} at ${formatTime(apt.startTimeUtc, tz)} has been cancelled. ✅\n\nYou have ${appointments.length - 1} other appointment(s):\n${list.split('\n').slice(1).join('\n')}` };
  }
  return { type: 'text', text: `Unable to cancel: ${result.error}` };
}

async function handleRescheduleStart(
  chatId: string,
  phoneNumber: string,
  redis: Redis,
): Promise<BookingResponse> {
  const appointments = await engine.getCustomerAppointments(phoneNumber.replace(/\D/g, ''));
  if (appointments.length === 0) {
    return { type: 'text', text: 'You don\'t have any upcoming appointments to reschedule.' };
  }

  const apt = appointments[0];
  const settings = await prisma.bookingSettings.findUnique({ where: { id: 'default' } });
  const tz = settings?.businessTimezone || 'Asia/Kolkata';

  const state: BookingConversationState = {
    step: 'RESCHEDULE_DATE',
    appointmentId: apt.id,
  };
  await setState(redis, chatId, state);

  return { type: 'text', text: `Let's reschedule your appointment on ${formatDate(apt.startTimeUtc, tz)} at ${formatTime(apt.startTimeUtc, tz)}.\n\nWhat new date would you prefer?` };
}

async function handleRescheduleDateSelection(
  chatId: string,
  text: string,
  state: BookingConversationState,
  redis: Redis,
  timezone: string,
): Promise<BookingResponse> {
  const parsed = parseNaturalDate(text);
  if (!parsed.date) {
    return { type: 'text', text: 'I couldn\'t understand that date. Please try again (e.g., "tomorrow", "next Monday").' };
  }

  let googleEvents: { start: Date; end: Date }[] = [];
  try {
    const dayEnd = new Date(parsed.date);
    dayEnd.setDate(dayEnd.getDate() + 1);
    googleEvents = await gcal.getCalendarEvents(parsed.date, dayEnd);
  } catch { /* proceed */ }

  const slots = await engine.getAvailableSlots(parsed.date, timezone, googleEvents);
  const available = slots.filter(s => s.available);

  if (available.length === 0) {
    return { type: 'text', text: `No slots available on ${formatDate(parsed.date, timezone)}. Try another date?` };
  }

  state.step = 'RESCHEDULE_TIME';
  state.preferredDate = parsed.date.toISOString().split('T')[0];
  await setState(redis, chatId, state);

  const slotRows = available.slice(0, 10).map((s, i) => ({
    id: `slot_${i + 1}`,
    title: `${formatTime(s.start, timezone)} - ${formatTime(s.end, timezone)}`,
    description: `Slot ${i + 1}`,
  }));

  return {
    type: 'list',
    body: `Available slots on *${formatDate(parsed.date, timezone)}*:`,
    buttonText: '🕐 Pick Slot',
    sections: [{ title: 'Available Slots', rows: slotRows }],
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
  const timezone = settings?.businessTimezone || 'Asia/Kolkata';
  const dateObj = new Date(state.preferredDate + 'T00:00:00');

  const slots = await engine.getAvailableSlots(dateObj, timezone);
  const available = slots.filter(s => s.available);

  let num = NaN;
  const slotMatch = text.match(/^slot_(\d+)$/);
  if (slotMatch) num = parseInt(slotMatch[1]);
  else num = parseInt(text.trim());

  if (isNaN(num) || num < 1 || num > available.length) {
    return { type: 'text', text: 'Invalid selection. Please reply with a slot number.' };
  }

  const selected = available[num - 1];
  const result = await engine.rescheduleAppointment(
    state.appointmentId,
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
    await calendarQueue.add('sync', { action: 'CREATE', appointmentId: result.appointment.id });
  } catch { /* non-critical */ }

  await clearState(redis, chatId);

  return {
    type: 'text',
    text: `✅ *Appointment Rescheduled!*\n\n📅 ${formatDate(selected.start, timezone)}\n🕐 ${formatTime(selected.start, timezone)} - ${formatTime(selected.end, timezone)}\n\nYou'll receive updated reminders. 🙏`,
  };
}

async function handleViewAppointments(phoneNumber: string): Promise<BookingResponse> {
  const appointments = await engine.getCustomerAppointments(phoneNumber.replace(/\D/g, ''));
  if (appointments.length === 0) {
    return { type: 'text', text: 'You don\'t have any upcoming appointments.\n\nWould you like to book one?' };
  }

  const settings = await prisma.bookingSettings.findUnique({ where: { id: 'default' } });
  const tz = settings?.businessTimezone || 'Asia/Kolkata';

  const list = appointments
    .map((a, i) => `${i + 1}. 📅 ${formatDate(a.startTimeUtc, tz)} at ${formatTime(a.startTimeUtc, tz)} — *${a.status}*`)
    .join('\n');

  return { type: 'text', text: `📋 *Your Upcoming Appointments:*\n\n${list}\n\nTo cancel or reschedule, just let me know!` };
}

// ============================
// Formatting Helpers
// ============================

function formatDate(date: Date, timezone: string): string {
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: timezone,
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(date);
}

function formatTime(date: Date, timezone: string): string {
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: timezone,
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(date);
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
    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
    const parts = formatter.formatToParts(slot.start);
    const h = parseInt(parts.find(p => p.type === 'hour')?.value || '0');
    const m = parseInt(parts.find(p => p.type === 'minute')?.value || '0');
    const slotMinutes = h * 60 + m;

    const diff = Math.abs(slotMinutes - prefMinutes);
    if (diff < closestDiff) {
      closestDiff = diff;
      closest = slot;
    }
  }

  return closest;
}
