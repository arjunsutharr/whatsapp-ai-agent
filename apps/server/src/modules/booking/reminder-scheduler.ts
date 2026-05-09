/**
 * Reminder Scheduler.
 *
 * Schedules BullMQ delayed jobs for appointment reminders.
 *
 * Design decisions:
 * - Rolling scheduling: only schedule reminders ≤48h ahead (daily cron catches the rest)
 * - Idempotency keys prevent duplicate sends
 * - Stores BullMQ job IDs for cancellation
 * - Business-hours-aware delivery (clamp to 8AM–9PM)
 * - Supports both 'before' (relative) and 'fixed_time' (absolute) timing modes
 */

import { prisma, ReminderStatus } from '@repo/database';
import { getBookingRemindersQueue } from './queues.js';
import { createModuleLogger } from '../../infra/logger.js';
import { getTimePartsInTz, setTimeInTz, addDaysInTz, getBusinessTimezone } from '../../infra/date-utils.js';
import {
  REMINDER_CONFIGS,
  ROLLING_WINDOW_MS,
  DEFAULT_DELIVERY_START,
  DEFAULT_DELIVERY_END,
  type ReminderConfig,
} from './reminder-config.js';

const log = createModuleLogger('booking:reminders');

/**
 * Compute the raw send time for a reminder based on its timing mode.
 */
function computeSendTime(config: ReminderConfig, appointmentStart: Date, timezone: string): Date {
  if (config.timing.mode === 'before') {
    return new Date(appointmentStart.getTime() - config.timing.offsetMs);
  }

  // fixed_time: send at a specific clock time on the appointment day
  return setTimeInTz(appointmentStart, config.timing.hour, config.timing.minute, timezone);
}

/**
 * Schedule reminders for an appointment.
 * Only schedules reminders that fall within the rolling window (48h).
 */
export async function scheduleReminders(appointmentId: string): Promise<void> {
  const appointment = await prisma.appointment.findUnique({ where: { id: appointmentId } });
  if (!appointment) return;

  const settings = await prisma.bookingSettings.findUnique({ where: { id: 'default' } });
  const timezone = await getBusinessTimezone();
  const queue = getBookingRemindersQueue();
  const now = Date.now();
  let scheduledCount = 0;

  for (const config of REMINDER_CONFIGS) {
    const scheduledFor = computeSendTime(config, appointment.startTimeUtc, timezone);

    // Skip if already past
    if (scheduledFor.getTime() <= now) continue;

    // Rolling window: only schedule if within 48h
    if (scheduledFor.getTime() > now + ROLLING_WINDOW_MS) continue;

    // Idempotency key
    const idempotencyKey = `${appointmentId}_${config.type}`;

    // Check if already scheduled
    const existing = await prisma.appointmentReminder.findFirst({
      where: { appointmentId, reminderType: config.type, status: ReminderStatus.SCHEDULED },
    });
    if (existing) continue;

    // Clamp to business hours (skip for fixed_time — already set intentionally)
    const deliveryTime = config.timing.mode === 'fixed_time'
      ? scheduledFor
      : clampToBusinessHours(
          scheduledFor,
          settings?.reminderDeliveryStart || DEFAULT_DELIVERY_START,
          settings?.reminderDeliveryEnd || DEFAULT_DELIVERY_END,
          timezone,
        );

    const delay = Math.max(deliveryTime.getTime() - now, 1000);

    // Determine target phone number
    const phoneNumber = config.target === 'admin'
      ? (settings?.adminWhatsappNumber || process.env.ADMIN_WHATSAPP_NUMBER || '')
      : appointment.phoneNumber;

    if (!phoneNumber) {
      log.warn({ appointmentId, type: config.type }, 'No phone number for reminder — skipping');
      continue;
    }

    // Add to BullMQ
    const job = await queue.add(
      'send-reminder',
      {
        appointmentId,
        reminderType: config.type,
        phoneNumber,
        customerName: appointment.customerName,
        startTimeUtc: appointment.startTimeUtc.toISOString(),
        timezone,
        messageTemplate: config.messageTemplate,
        idempotencyKey,
      },
      { delay, jobId: idempotencyKey },
    );

    // Store reminder record
    await prisma.appointmentReminder.create({
      data: {
        appointmentId,
        reminderType: config.type,
        scheduledFor: deliveryTime,
        status: ReminderStatus.SCHEDULED,
        jobId: job.id,
        idempotencyKey,
      },
    });

    log.info({ appointmentId, type: config.type, delayMs: delay }, 'Reminder scheduled');
    scheduledCount++;
  }

  // Only mark as scheduled if at least 1 reminder was actually created
  if (scheduledCount > 0) {
    await prisma.appointment.update({
      where: { id: appointmentId },
      data: { reminderScheduled: true },
    });
  }
}

/**
 * Cancel all pending reminders for an appointment.
 */
export async function cancelReminders(appointmentId: string): Promise<void> {
  const reminders = await prisma.appointmentReminder.findMany({
    where: { appointmentId, status: ReminderStatus.SCHEDULED },
  });

  const queue = getBookingRemindersQueue();

  for (const reminder of reminders) {
    if (reminder.jobId) {
      try {
        const job = await queue.getJob(reminder.jobId);
        if (job) await job.remove();
      } catch {
        // Job may already be processed or removed
      }
    }
  }

  await prisma.appointmentReminder.updateMany({
    where: { appointmentId, status: ReminderStatus.SCHEDULED },
    data: { status: ReminderStatus.CANCELLED },
  });

  log.info({ appointmentId, count: reminders.length }, 'Reminders cancelled');
}

/**
 * Rolling reminder cron — called periodically to schedule
 * reminders for appointments coming up in the next 48h
 * that don't have reminders scheduled yet.
 */
export async function scheduleUpcomingReminders(): Promise<number> {
  const now = new Date();
  const windowEnd = new Date(now.getTime() + ROLLING_WINDOW_MS);

  const appointments = await prisma.appointment.findMany({
    where: {
      startTimeUtc: { gte: now, lte: windowEnd },
      status: { in: ['PENDING', 'CONFIRMED'] },
      reminderScheduled: false,
    },
  });

  let scheduled = 0;
  for (const apt of appointments) {
    await scheduleReminders(apt.id);
    scheduled++;
  }

  if (scheduled > 0) {
    log.info({ count: scheduled }, 'Rolling reminder scheduling complete');
  }

  return scheduled;
}

/**
 * Clamp a delivery time to business hours.
 * If the time falls outside delivery window, push to the start of the window.
 */
function clampToBusinessHours(
  time: Date,
  startStr: string,
  endStr: string,
  timezone: string,
): Date {
  const { hour: curH, minute: curM } = getTimePartsInTz(time, timezone);
  const [startH, startM] = startStr.split(':').map(Number);
  const [endH, endM] = endStr.split(':').map(Number);

  const curMinutes = curH * 60 + curM;
  const startMinutes = startH * 60 + startM;
  const endMinutes = endH * 60 + endM;

  if (curMinutes >= startMinutes && curMinutes <= endMinutes) {
    return time; // Within business hours
  }

  // If before business hours, push to start of business hours same day
  if (curMinutes < startMinutes) {
    return setTimeInTz(time, startH, startM, timezone);
  }

  // If after business hours, push to next day's start
  const nextDay = addDaysInTz(time, 1, timezone);
  return setTimeInTz(nextDay, startH, startM, timezone);
}
