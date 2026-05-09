/**
 * Deterministic Scheduling Engine.
 *
 * ALL booking logic lives here. AI never touches this directly.
 * Architecture: AI Conversation → Booking Service APIs → This Engine → DB + Calendar
 *
 * Features:
 * - Double-booking prevention via DB transactions + Redis advisory locks
 * - Slot reservation (temporary hold)
 * - Booking cooldowns and limits
 * - Resilient calendar sync (booking succeeds even if GCal fails)
 * - Audit trail
 */

import { prisma, AppointmentStatus, CalendarSyncStatus } from '@repo/database';
import type Redis from 'ioredis';
import crypto from 'crypto';
import { generateSlots } from './slot-generator.js';
import type { CreateAppointmentInput, BookingValidationResult, TimeSlot, BookingMetrics } from './types.js';
import { createModuleLogger } from '../../infra/logger.js';
import { utcMidnight } from '../../infra/date-utils.js';

const log = createModuleLogger('booking:engine');

const SLOT_LOCK_PREFIX = 'booking:lock:';
const SLOT_RESERVATION_PREFIX = 'booking:reservation:';
const BOOKING_COOLDOWN_PREFIX = 'booking:cooldown:';

const SHORT_ID_PREFIX = '#';
const SHORT_ID_LENGTH = 8;

async function generateShortId(): Promise<string> {
  for (let i = 0; i < 10; i++) {
    const chars = crypto.randomBytes(SHORT_ID_LENGTH)
      .toString('base64url')
      .slice(0, SHORT_ID_LENGTH)
      .toUpperCase();
    const shortId = `${SHORT_ID_PREFIX}${chars}`;
    const exists = await prisma.appointment.findUnique({ where: { shortId } });
    if (!exists) return shortId;
  }
  // Fallback: timestamp-based
  return `${SHORT_ID_PREFIX}${Date.now().toString(36).toUpperCase().slice(-SHORT_ID_LENGTH)}`;
}

// ============================
// Slot Queries
// ============================

export async function getAvailableSlots(
  date: Date,
  timezone: string,
  googleEvents: { start: Date; end: Date }[] = [],
): Promise<TimeSlot[]> {
  const slots = await generateSlots({ date, timezone, googleEvents });
  const now = new Date();

  // Load booking settings for min notice
  const settings = await prisma.bookingSettings.findUnique({ where: { id: 'default' } });
  const minNoticeMs = (settings?.minNoticeMinutes || 120) * 60 * 1000;

  // Filter out past slots and those within minimum notice window
  return slots.filter(s => s.start.getTime() > now.getTime() + minNoticeMs);
}

// ============================
// Slot Reservation (Temporary Hold)
// ============================

export async function reserveSlot(
  redis: Redis,
  startUtc: Date,
  endUtc: Date,
  phoneNumber: string,
): Promise<{ reserved: boolean; key: string }> {
  const settings = await prisma.bookingSettings.findUnique({ where: { id: 'default' } });
  const ttlSeconds = (settings?.slotReservationMinutes || 5) * 60;
  const key = `${SLOT_RESERVATION_PREFIX}${startUtc.toISOString()}`;

  // Try to set (NX = only if not exists)
  const result = await redis.set(key, phoneNumber, 'EX', ttlSeconds, 'NX');
  if (result === 'OK') {
    return { reserved: true, key };
  }

  // Check if already reserved by same user
  const existing = await redis.get(key);
  if (existing === phoneNumber) {
    return { reserved: true, key };
  }

  return { reserved: false, key };
}

export async function releaseReservation(redis: Redis, key: string): Promise<void> {
  await redis.del(key);
}

// ============================
// Validation
// ============================

export async function validateBooking(
  input: CreateAppointmentInput,
  redis: Redis,
  excludeAppointmentId?: string,
): Promise<BookingValidationResult> {
  const settings = await prisma.bookingSettings.findUnique({ where: { id: 'default' } });

  // 1. Booking enabled?
  if (settings && !settings.bookingEnabled) {
    return { valid: false, reason: 'Booking is currently disabled.' };
  }

  // 2. Min notice check
  const minNoticeMs = (settings?.minNoticeMinutes || 120) * 60 * 1000;
  if (input.startTimeUtc.getTime() < Date.now() + minNoticeMs) {
    return { valid: false, reason: `Appointments must be booked at least ${settings?.minNoticeMinutes || 120} minutes in advance.` };
  }

  // 3. Max days ahead
  const maxDaysMs = (settings?.maxDaysAhead || 30) * 24 * 60 * 60 * 1000;
  if (input.startTimeUtc.getTime() > Date.now() + maxDaysMs) {
    return { valid: false, reason: `Cannot book more than ${settings?.maxDaysAhead || 30} days ahead.` };
  }

  // 4. Max active bookings per user
  const maxActive = settings?.maxActivePerUser || 1;
  const activeCount = await prisma.appointment.count({
    where: {
      phoneNumber: input.phoneNumber,
      status: { in: [AppointmentStatus.PENDING, AppointmentStatus.CONFIRMED] },
      endTimeUtc: { gt: new Date() },
      ...(excludeAppointmentId ? { id: { not: excludeAppointmentId } } : {}),
    },
  });
  if (activeCount >= maxActive) {
    return { valid: false, reason: `You can have at most ${maxActive} active appointments.` };
  }

  // 5. Cooldown check
  const cooldownMin = settings?.cooldownMinutes || 5;
  const cooldownKey = `${BOOKING_COOLDOWN_PREFIX}${input.phoneNumber}`;
  const lastBooking = await redis.get(cooldownKey);
  if (lastBooking) {
    return { valid: false, reason: `Please wait ${cooldownMin} minutes between bookings.` };
  }

  // 6. Duplicate check (same user, same time)
  const duplicate = await prisma.appointment.findFirst({
    where: {
      phoneNumber: input.phoneNumber,
      startTimeUtc: input.startTimeUtc,
      status: { in: [AppointmentStatus.PENDING, AppointmentStatus.CONFIRMED] },
    },
  });
  if (duplicate) {
    return { valid: false, reason: 'You already have an appointment at this time.' };
  }

  return { valid: true };
}

// ============================
// Create Appointment
// ============================

export async function createAppointment(
  input: CreateAppointmentInput,
  redis: Redis,
  excludeAppointmentId?: string,
): Promise<{ success: boolean; appointment?: any; error?: string }> {
  const lockKey = `${SLOT_LOCK_PREFIX}${input.startTimeUtc.toISOString()}`;

  // Advisory lock via Redis to prevent race conditions
  const lockAcquired = await redis.set(lockKey, '1', 'EX', 10, 'NX');
  if (!lockAcquired) {
    return { success: false, error: 'This slot is currently being booked. Please try again.' };
  }

  try {
    // Validate
    const validation = await validateBooking(input, redis, excludeAppointmentId);
    if (!validation.valid) {
      return { success: false, error: validation.reason };
    }

    // Final availability recheck inside transaction
    const appointment = await prisma.$transaction(async (tx) => {
      // Check for overlapping appointments (SELECT FOR UPDATE equivalent)
      const conflicts = await tx.appointment.findMany({
        where: {
          startTimeUtc: { lt: input.endTimeUtc },
          endTimeUtc: { gt: input.startTimeUtc },
          status: { in: [AppointmentStatus.PENDING, AppointmentStatus.CONFIRMED] },
        },
      });

      if (conflicts.length > 0) {
        throw new Error('SLOT_TAKEN');
      }

      // Check blocked slots
      const blockedConflicts = await tx.blockedSlot.findMany({
        where: {
          startTimeUtc: { lt: input.endTimeUtc },
          endTimeUtc: { gt: input.startTimeUtc },
        },
      });

      if (blockedConflicts.length > 0) {
        throw new Error('SLOT_BLOCKED');
      }

      // Get booking settings for approval mode
      const settings = await tx.bookingSettings.findUnique({ where: { id: 'default' } });
      const status = settings?.requireApproval ? AppointmentStatus.PENDING : AppointmentStatus.CONFIRMED;

      const shortId = await generateShortId();

      // Create appointment
      return tx.appointment.create({
        data: {
          customerName: input.customerName,
          phoneNumber: input.phoneNumber,
          startTimeUtc: input.startTimeUtc,
          endTimeUtc: input.endTimeUtc,
          timezone: input.timezone || 'Asia/Kolkata',
          status,
          notes: input.notes,
          createdBy: input.createdBy || 'customer',
          calendarSyncStatus: CalendarSyncStatus.PENDING,
          shortId,
        },
      });
    });

    // Set cooldown
    const settings = await prisma.bookingSettings.findUnique({ where: { id: 'default' } });
    const cooldownSec = (settings?.cooldownMinutes || 5) * 60;
    await redis.set(`${BOOKING_COOLDOWN_PREFIX}${input.phoneNumber}`, '1', 'EX', cooldownSec);

    // Release slot reservation if any
    const reservationKey = `${SLOT_RESERVATION_PREFIX}${input.startTimeUtc.toISOString()}`;
    await redis.del(reservationKey);

    // Audit log
    await prisma.auditLog.create({
      data: {
        action: 'BOOKING_CREATED',
        details: {
          appointmentId: appointment.id,
          customerName: input.customerName,
          phoneNumber: input.phoneNumber,
          startTimeUtc: input.startTimeUtc.toISOString(),
          status: appointment.status,
        },
        performedBy: input.createdBy || 'customer',
      },
    });

    log.info({ appointmentId: appointment.id }, 'Appointment created');
    return { success: true, appointment };
  } catch (err: any) {
    if (err.message === 'SLOT_TAKEN') {
      return { success: false, error: 'This slot has just been booked by someone else. Please choose another.' };
    }
    if (err.message === 'SLOT_BLOCKED') {
      return { success: false, error: 'This time slot is blocked. Please choose another.' };
    }
    log.error({ error: err.message }, 'Failed to create appointment');
    return { success: false, error: 'Failed to create appointment. Please try again.' };
  } finally {
    await redis.del(lockKey);
  }
}

// ============================
// Cancel Appointment
// ============================

export async function cancelAppointment(
  appointmentId: string,
  cancelledBy: string = 'customer',
): Promise<{ success: boolean; error?: string }> {
  try {
    const appointment = await prisma.appointment.findUnique({
      where: { id: appointmentId },
      include: { reminders: true },
    });

    if (!appointment) {
      return { success: false, error: 'Appointment not found.' };
    }

    if (appointment.status === AppointmentStatus.CANCELLED) {
      return { success: false, error: 'Appointment is already cancelled.' };
    }

    await prisma.$transaction(async (tx) => {
      await tx.appointment.update({
        where: { id: appointmentId },
        data: { status: AppointmentStatus.CANCELLED },
      });

      // Cancel pending reminders
      await tx.appointmentReminder.updateMany({
        where: {
          appointmentId,
          status: 'SCHEDULED',
        },
        data: { status: 'CANCELLED' },
      });
    });

    // Delete from Google Calendar if synced
    if (appointment.googleEventId) {
      try {
        const { getCalendarSyncQueue } = await import('./queues.js');
        const calendarQueue = getCalendarSyncQueue();
        await calendarQueue.add('sync', {
          action: 'DELETE',
          appointmentId,
          googleEventId: appointment.googleEventId,
        });
      } catch {
        // Non-critical — calendar delete failure shouldn't block cancellation
        log.warn({ appointmentId }, 'Failed to queue calendar event deletion');
      }
    }

    await prisma.auditLog.create({
      data: {
        action: 'BOOKING_CANCELLED',
        details: { appointmentId, cancelledBy },
        performedBy: cancelledBy,
      },
    });

    log.info({ appointmentId }, 'Appointment cancelled');
    return { success: true };
  } catch (err: any) {
    log.error({ error: err.message, appointmentId }, 'Failed to cancel appointment');
    return { success: false, error: 'Failed to cancel appointment.' };
  }
}

// ============================
// Reschedule Appointment
// ============================

export async function rescheduleAppointment(
  appointmentId: string,
  newStartUtc: Date,
  newEndUtc: Date,
  redis: Redis,
): Promise<{ success: boolean; appointment?: any; error?: string }> {
  const existing = await prisma.appointment.findUnique({ where: { id: appointmentId } });
  if (!existing) {
    return { success: false, error: 'Appointment not found.' };
  }

  if (![AppointmentStatus.PENDING, AppointmentStatus.CONFIRMED].includes(existing.status as any)) {
    return { success: false, error: 'Only pending or confirmed appointments can be rescheduled.' };
  }

  const lockKey = `${SLOT_LOCK_PREFIX}${newStartUtc.toISOString()}`;
  const lockAcquired = await redis.set(lockKey, '1', 'EX', 10, 'NX');
  if (!lockAcquired) {
    return { success: false, error: 'This slot is currently being booked. Please try again.' };
  }

  try {
    // Check for conflicts at the new time (exclude self)
    const appointment = await prisma.$transaction(async (tx) => {
      const conflicts = await tx.appointment.findMany({
        where: {
          startTimeUtc: { lt: newEndUtc },
          endTimeUtc: { gt: newStartUtc },
          status: { in: [AppointmentStatus.PENDING, AppointmentStatus.CONFIRMED] },
          id: { not: appointmentId },
        },
      });

      if (conflicts.length > 0) {
        throw new Error('SLOT_TAKEN');
      }

      const blockedConflicts = await tx.blockedSlot.findMany({
        where: {
          startTimeUtc: { lt: newEndUtc },
          endTimeUtc: { gt: newStartUtc },
        },
      });

      if (blockedConflicts.length > 0) {
        throw new Error('SLOT_BLOCKED');
      }

      // Update the appointment in-place
      const updated = await tx.appointment.update({
        where: { id: appointmentId },
        data: {
          startTimeUtc: newStartUtc,
          endTimeUtc: newEndUtc,
          calendarSyncStatus: CalendarSyncStatus.PENDING,
        },
      });

      // Cancel old reminders
      await tx.appointmentReminder.updateMany({
        where: { appointmentId, status: 'SCHEDULED' },
        data: { status: 'CANCELLED' },
      });

      return updated;
    });

    await prisma.auditLog.create({
      data: {
        action: 'BOOKING_RESCHEDULED',
        details: {
          appointmentId,
          oldStartTimeUtc: existing.startTimeUtc.toISOString(),
          newStartTimeUtc: newStartUtc.toISOString(),
        },
        performedBy: 'customer',
      },
    });

    log.info({ appointmentId }, 'Appointment rescheduled');
    return { success: true, appointment };
  } catch (err: any) {
    if (err.message === 'SLOT_TAKEN') {
      return { success: false, error: 'This slot has just been booked by someone else. Please choose another.' };
    }
    if (err.message === 'SLOT_BLOCKED') {
      return { success: false, error: 'This time slot is blocked. Please choose another.' };
    }
    log.error({ error: err.message, appointmentId }, 'Failed to reschedule appointment');
    return { success: false, error: 'Failed to reschedule. Please try again.' };
  } finally {
    await redis.del(lockKey);
  }
}

// ============================
// Update Appointment Status
// ============================

export async function updateAppointmentStatus(
  appointmentId: string,
  status: AppointmentStatus,
  performedBy: string = 'admin',
): Promise<{ success: boolean; error?: string }> {
  try {
    await prisma.appointment.update({
      where: { id: appointmentId },
      data: { status },
    });

    await prisma.auditLog.create({
      data: {
        action: `BOOKING_STATUS_${status}`,
        details: { appointmentId, newStatus: status },
        performedBy,
      },
    });

    return { success: true };
  } catch {
    return { success: false, error: 'Failed to update status.' };
  }
}

// ============================
// Block/Unblock Slots
// ============================

export async function blockSlot(
  startUtc: Date,
  endUtc: Date,
  reason?: string,
): Promise<{ success: boolean; blockedSlot?: any }> {
  const blockedSlot = await prisma.blockedSlot.create({
    data: { startTimeUtc: startUtc, endTimeUtc: endUtc, reason },
  });

  await prisma.auditLog.create({
    data: {
      action: 'SLOT_BLOCKED',
      details: { blockedSlotId: blockedSlot.id, startUtc: startUtc.toISOString(), reason },
      performedBy: 'admin',
    },
  });

  return { success: true, blockedSlot };
}

export async function unblockSlot(id: string): Promise<{ success: boolean }> {
  await prisma.blockedSlot.delete({ where: { id } });
  return { success: true };
}

// ============================
// Metrics
// ============================

export async function getBookingMetrics(): Promise<BookingMetrics> {
  const now = new Date();
  const todayStart = utcMidnight(now);
  const todayEnd = new Date(todayStart.getTime() + 24 * 60 * 60 * 1000 - 1);

  const [
    totalBookings,
    todayBookings,
    upcomingBookings,
    cancelledCount,
    noShowCount,
    completedCount,
    remindersSent,
    remindersFailed,
    calendarSyncFailures,
  ] = await Promise.all([
    prisma.appointment.count(),
    prisma.appointment.count({
      where: { startTimeUtc: { gte: todayStart, lte: todayEnd } },
    }),
    prisma.appointment.count({
      where: {
        startTimeUtc: { gt: now },
        status: { in: [AppointmentStatus.PENDING, AppointmentStatus.CONFIRMED] },
      },
    }),
    prisma.appointment.count({ where: { status: AppointmentStatus.CANCELLED } }),
    prisma.appointment.count({ where: { status: AppointmentStatus.NO_SHOW } }),
    prisma.appointment.count({ where: { status: AppointmentStatus.COMPLETED } }),
    prisma.appointmentReminder.count({ where: { status: 'SENT' } }),
    prisma.appointmentReminder.count({ where: { status: 'FAILED' } }),
    prisma.appointment.count({ where: { calendarSyncStatus: 'FAILED' } }),
  ]);

  return {
    totalBookings,
    todayBookings,
    upcomingBookings,
    cancelledCount,
    noShowCount,
    completedCount,
    remindersSent,
    remindersFailed,
    calendarSyncFailures,
  };
}

// ============================
// Queries
// ============================

export async function getAppointmentsByDateRange(
  from: Date,
  to: Date,
  status?: AppointmentStatus,
) {
  return prisma.appointment.findMany({
    where: {
      startTimeUtc: { gte: from, lte: to },
      ...(status ? { status } : {}),
    },
    include: { reminders: true },
    orderBy: { startTimeUtc: 'asc' },
  });
}

export async function getAppointmentById(id: string) {
  return prisma.appointment.findUnique({
    where: { id },
    include: { reminders: true },
  });
}

export async function getCustomerAppointments(phoneNumber: string) {
  return prisma.appointment.findMany({
    where: {
      phoneNumber,
      status: { in: [AppointmentStatus.PENDING, AppointmentStatus.CONFIRMED] },
      startTimeUtc: { gt: new Date() },
    },
    orderBy: { startTimeUtc: 'asc' },
  });
}

/**
 * Find appointments by Contact ID (primary) with phone fallback (backward compat).
 * This is the preferred method — avoids LID/phone mismatch issues.
 */
export async function getCustomerAppointmentsByContact(
  contactId: string | null,
  phoneNumber: string,
) {
  // Primary: search by contactId
  if (contactId) {
    const byContact = await prisma.appointment.findMany({
      where: {
        contactId,
        status: { in: [AppointmentStatus.PENDING, AppointmentStatus.CONFIRMED] },
        startTimeUtc: { gt: new Date() },
      },
      orderBy: { startTimeUtc: 'asc' },
    });
    if (byContact.length > 0) return byContact;
  }

  // Fallback: search by phone (for old bookings without contactId)
  return getCustomerAppointments(phoneNumber);
}

/**
 * Auto-complete past appointments that are still PENDING/CONFIRMED.
 * Should be called periodically (e.g., every hour) to keep data clean.
 * Returns the number of appointments marked as COMPLETED.
 */
export async function autoCompletePastAppointments(): Promise<number> {
  const result = await prisma.appointment.updateMany({
    where: {
      endTimeUtc: { lt: new Date() },
      status: { in: [AppointmentStatus.PENDING, AppointmentStatus.CONFIRMED] },
    },
    data: { status: AppointmentStatus.COMPLETED },
  });

  return result.count;
}
