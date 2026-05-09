/**
 * BullMQ Reminder Worker.
 *
 * Processes delayed reminder jobs and sends WhatsApp messages
 * via the existing Baileys client.
 *
 * Features:
 * - Deduplication via idempotency key check
 * - Retry with exponential backoff (configured in queue)
 * - Updates reminder status on success/failure
 * - Sends to admin or customer based on reminder type
 */

import { Worker } from 'bullmq';
import { prisma, ReminderStatus } from '@repo/database';
import { formatDisplayDateInTz, formatTimeInTz } from '../../infra/date-utils.js';
import { createModuleLogger } from '../../infra/logger.js';
import { getWhatsAppClient } from '../../infra/service-registry.js';
import type Redis from 'ioredis';

const log = createModuleLogger('booking:worker');

interface ReminderJobData {
  appointmentId: string;
  reminderType: string;
  phoneNumber: string;
  customerName: string;
  startTimeUtc: string;
  timezone: string;
  messageTemplate: string;
  idempotencyKey: string;
}

export function startReminderWorker(redis: Redis): Worker {
  const connection = {
    host: redis.options.host || 'localhost',
    port: redis.options.port || 6379,
    password: redis.options.password,
    tls: redis.options.tls ? {} : undefined,
  };

  const worker = new Worker<ReminderJobData>(
    'booking-reminders',
    async (job) => {
      const { appointmentId, reminderType, phoneNumber, customerName, startTimeUtc, timezone, messageTemplate, idempotencyKey } = job.data;

      log.info({ appointmentId, reminderType, jobId: job.id }, 'Processing reminder');

      // Deduplication: check if already sent
      const existing = await prisma.appointmentReminder.findFirst({
        where: { idempotencyKey, status: ReminderStatus.SENT },
      });
      if (existing) {
        log.info({ idempotencyKey }, 'Reminder already sent — skipping');
        return;
      }

      // Check appointment still active
      const appointment = await prisma.appointment.findUnique({ where: { id: appointmentId } });
      if (!appointment || !['PENDING', 'CONFIRMED'].includes(appointment.status)) {
        log.info({ appointmentId }, 'Appointment no longer active — skipping reminder');
        await updateReminderStatus(idempotencyKey, ReminderStatus.CANCELLED);
        return;
      }

      // Build message
      const message = buildReminderMessage(messageTemplate, customerName, startTimeUtc, timezone);

      // Send via WhatsApp
      const waClient = getWhatsAppClient();
      if (!waClient || !waClient.isReady()) {
        throw new Error('WhatsApp not connected — will retry');
      }

      const sock = waClient.getSocket();
      if (!sock) throw new Error('No WhatsApp socket');

      const jid = `${phoneNumber}@s.whatsapp.net`;
      await sock.sendMessage(jid, { text: message });

      // Mark as sent
      await prisma.appointmentReminder.updateMany({
        where: { idempotencyKey },
        data: {
          status: ReminderStatus.SENT,
          sentAt: new Date(),
          attempts: { increment: 1 },
        },
      });

      await prisma.auditLog.create({
        data: {
          action: 'REMINDER_SENT',
          details: { appointmentId, reminderType, phoneNumber },
          performedBy: 'system',
        },
      });

      log.info({ appointmentId, reminderType, phoneNumber }, 'Reminder sent successfully');
    },
    {
      connection,
      concurrency: 5,
      limiter: { max: 10, duration: 60000 }, // Max 10 reminders per minute
    },
  );

  worker.on('failed', async (job, err) => {
    log.error({ jobId: job?.id, error: err.message }, 'Reminder job failed');
    if (job?.data.idempotencyKey) {
      await prisma.appointmentReminder.updateMany({
        where: { idempotencyKey: job.data.idempotencyKey },
        data: {
          attempts: { increment: 1 },
          lastError: err.message,
          ...(job.attemptsMade >= (job.opts.attempts || 3) - 1
            ? { status: ReminderStatus.FAILED }
            : {}),
        },
      });
    }
  });

  worker.on('completed', (job) => {
    log.debug({ jobId: job.id }, 'Reminder job completed');
  });

  log.info('Reminder worker started');
  return worker;
}

/**
 * Calendar sync worker — processes calendar create/update/delete jobs.
 */
export function startCalendarSyncWorker(redis: Redis): Worker {
  const connection = {
    host: redis.options.host || 'localhost',
    port: redis.options.port || 6379,
    password: redis.options.password,
    tls: redis.options.tls ? {} : undefined,
  };

  const worker = new Worker(
    'calendar-sync',
    async (job) => {
      const { action, appointmentId, googleEventId, data: eventData } = job.data;

      // Dynamic import to avoid circular deps
      const gcal = await import('./google-calendar.js');

      switch (action) {
        case 'CREATE': {
          const appointment = await prisma.appointment.findUnique({ where: { id: appointmentId } });
          if (appointment) {
            await gcal.createCalendarEvent(appointment);
          }
          break;
        }
        case 'DELETE': {
          if (googleEventId) {
            await gcal.deleteCalendarEvent(googleEventId);
          }
          break;
        }
        case 'UPDATE': {
          if (googleEventId && eventData) {
            // Re-read appointment to get the latest phone (may have been resolved since creation)
            const apt = await prisma.appointment.findUnique({
              where: { id: appointmentId },
              include: { contact: true },
            });
            const phone = apt?.contact?.phoneNumber || apt?.phoneNumber || '';
            await gcal.updateCalendarEvent(googleEventId, {
              ...eventData,
              phoneNumber: phone,
              appointmentId,
            });
          }
          break;
        }
      }
    },
    { connection, concurrency: 3 },
  );

  worker.on('failed', (job, err) => {
    log.error({ jobId: job?.id, error: err.message }, 'Calendar sync job failed');
  });

  log.info('Calendar sync worker started');
  return worker;
}

// ============================
// Message Templates
// ============================

function buildReminderMessage(
  template: string,
  customerName: string,
  startTimeUtc: string,
  timezone: string,
): string {
  const date = new Date(startTimeUtc);
  const formattedDate = formatDisplayDateInTz(date, timezone);
  const formattedTime = formatTimeInTz(date, timezone);
  const formattedDateTime = `${formattedDate} at ${formattedTime}`;

  switch (template) {
    case 'admin_day_before':
      return `📅 *Reminder*\n\nYou have an appointment with *${customerName}* tomorrow.\n\n🕐 ${formattedDateTime}\n\nPlease prepare accordingly.`;

    case 'admin_same_day':
      return `⏰ *Upcoming Appointment*\n\nYour appointment with *${customerName}* is in 1 hour.\n\n🕐 ${formattedDateTime}`;

    case 'customer_day_before':
      return `🙏 *Appointment Reminder*\n\nHi ${customerName},\n\nThis is a reminder for your appointment tomorrow.\n\n📅 ${formattedDateTime}\n\nIf you need to reschedule, please let us know.`;

    case 'customer_morning':
      return `☀️ *Good Morning, ${customerName}!*\n\nJust a reminder — you have an appointment today.\n\n📅 ${formattedDateTime}\n\nWe look forward to seeing you! 🙏`;

    case 'customer_same_day':
      return `⏰ *Appointment in 2 Hours*\n\nHi ${customerName},\n\nYour appointment is coming up soon!\n\n📅 ${formattedDateTime}\n\nPlease be on time. See you soon! 🙏`;

    case 'customer_1_hour':
      return `🔔 *Starting in 1 Hour!*\n\nHi ${customerName},\n\nYour appointment begins in about 1 hour.\n\n📅 ${formattedDateTime}\n\nSee you shortly! 🙏`;

    default:
      return `Reminder: Your appointment is on ${formattedDateTime}.`;
  }
}

async function updateReminderStatus(idempotencyKey: string, status: ReminderStatus): Promise<void> {
  await prisma.appointmentReminder.updateMany({
    where: { idempotencyKey },
    data: { status },
  });
}
