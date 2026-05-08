/**
 * BullMQ Queue Definitions for the Booking System.
 */

import { Queue } from 'bullmq';
import type Redis from 'ioredis';

let bookingRemindersQueue: Queue | null = null;
let calendarSyncQueue: Queue | null = null;

export function initBookingQueues(redis: Redis) {
  const connection = {
    host: redis.options.host || 'localhost',
    port: redis.options.port || 6379,
    password: redis.options.password,
    tls: redis.options.tls ? {} : undefined,
  };

  bookingRemindersQueue = new Queue('booking-reminders', {
    connection,
    defaultJobOptions: {
      attempts: 3,
      backoff: { type: 'exponential', delay: 5000 },
      removeOnComplete: { count: 1000 },
      removeOnFail: { count: 500 },
    },
  });

  calendarSyncQueue = new Queue('calendar-sync', {
    connection,
    defaultJobOptions: {
      attempts: 5,
      backoff: { type: 'exponential', delay: 10000 },
      removeOnComplete: { count: 500 },
      removeOnFail: { count: 200 },
    },
  });

  return { bookingRemindersQueue, calendarSyncQueue };
}

export function getBookingRemindersQueue(): Queue {
  if (!bookingRemindersQueue) throw new Error('Booking reminders queue not initialized');
  return bookingRemindersQueue;
}

export function getCalendarSyncQueue(): Queue {
  if (!calendarSyncQueue) throw new Error('Calendar sync queue not initialized');
  return calendarSyncQueue;
}

export async function closeBookingQueues(): Promise<void> {
  await bookingRemindersQueue?.close();
  await calendarSyncQueue?.close();
}
