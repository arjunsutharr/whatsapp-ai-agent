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
 */

import { prisma, ReminderType, ReminderStatus } from '@repo/database';
import { getBookingRemindersQueue } from './queues.js';
import { createModuleLogger } from '../../infra/logger.js';

const log = createModuleLogger('booking:reminders');

const ROLLING_WINDOW_MS = 48 * 60 * 60 * 1000; // 48 hours

interface ReminderConfig {
  type: ReminderType;
  offsetMs: number;       // How long before appointment
  messageTemplate: 'admin_day_before' | 'admin_same_day' | 'customer_day_before' | 'customer_same_day';
}

const REMINDER_CONFIGS: ReminderConfig[] = [
  { type: ReminderType.ADMIN_DAY_BEFORE, offsetMs: 24 * 60 * 60 * 1000, messageTemplate: 'admin_day_before' },
  { type: ReminderType.ADMIN_SAME_DAY, offsetMs: 2 * 60 * 60 * 1000, messageTemplate: 'admin_same_day' },
  { type: ReminderType.CUSTOMER_DAY_BEFORE, offsetMs: 24 * 60 * 60 * 1000, messageTemplate: 'customer_day_before' },
  { type: ReminderType.CUSTOMER_SAME_DAY, offsetMs: 1 * 60 * 60 * 1000, messageTemplate: 'customer_same_day' },
];

/**
 * Schedule reminders for an appointment.
 * Only schedules reminders that fall within the rolling window (48h).
 */
export async function scheduleReminders(appointmentId: string): Promise<void> {
  const appointment = await prisma.appointment.findUnique({ where: { id: appointmentId } });
  if (!appointment) return;

  const settings = await prisma.bookingSettings.findUnique({ where: { id: 'default' } });
  const queue = getBookingRemindersQueue();
  const now = Date.now();

  for (const config of REMINDER_CONFIGS) {
    const scheduledFor = new Date(appointment.startTimeUtc.getTime() - config.offsetMs);

    // Skip if already past
    if (scheduledFor.getTime() <= now) continue;

    // Rolling window: only schedule if within 48h
    if (scheduledFor.getTime() > now + ROLLING_WINDOW_MS) continue;

    // Idempotency key
    const idempotencyKey = `${appointmentId}:${config.type}`;

    // Check if already scheduled
    const existing = await prisma.appointmentReminder.findFirst({
      where: { appointmentId, reminderType: config.type, status: ReminderStatus.SCHEDULED },
    });
    if (existing) continue;

    // Clamp to business hours
    const deliveryTime = clampToBusinessHours(
      scheduledFor,
      settings?.reminderDeliveryStart || '08:00',
      settings?.reminderDeliveryEnd || '21:00',
      settings?.businessTimezone || 'Asia/Kolkata',
    );

    const delay = Math.max(deliveryTime.getTime() - now, 1000);

    // Determine target phone number
    const isAdminReminder = config.type === ReminderType.ADMIN_DAY_BEFORE || config.type === ReminderType.ADMIN_SAME_DAY;
    const phoneNumber = isAdminReminder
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
        timezone: appointment.timezone,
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
  }

  await prisma.appointment.update({
    where: { id: appointmentId },
    data: { reminderScheduled: true },
  });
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
  const formatter = new Intl.DateTimeFormat('en-US', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: timezone,
  });
  const currentTime = formatter.format(time);
  const [startH, startM] = startStr.split(':').map(Number);
  const [endH, endM] = endStr.split(':').map(Number);
  const [curH, curM] = currentTime.split(':').map(Number);

  const curMinutes = curH * 60 + curM;
  const startMinutes = startH * 60 + startM;
  const endMinutes = endH * 60 + endM;

  if (curMinutes >= startMinutes && curMinutes <= endMinutes) {
    return time; // Within business hours
  }

  // If before business hours, push to start
  if (curMinutes < startMinutes) {
    const diff = (startMinutes - curMinutes) * 60 * 1000;
    return new Date(time.getTime() + diff);
  }

  // If after business hours, push to next day's start
  const nextDayDiff = ((24 * 60 - curMinutes) + startMinutes) * 60 * 1000;
  return new Date(time.getTime() + nextDayDiff);
}
