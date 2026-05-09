/**
 * Centralized Reminder Configuration.
 *
 * All reminder timings and templates are defined here.
 * Change these values to adjust when reminders are sent.
 *
 * TIMING TYPES:
 * - 'before': sends X ms BEFORE the appointment
 * - 'fixed_time': sends at a fixed time on the appointment day (e.g., 8 AM morning reminder)
 */

import { ReminderType } from '@repo/database';

// ============================
// Timing Constants (in milliseconds)
// ============================

const HOURS = (h: number) => h * 60 * 60 * 1000;
const MINUTES = (m: number) => m * 60 * 1000;

// ============================
// Reminder Config
// ============================

export interface ReminderConfig {
  type: ReminderType;
  timing:
    | { mode: 'before'; offsetMs: number }
    | { mode: 'fixed_time'; hour: number; minute: number };
  messageTemplate: string;
  target: 'admin' | 'customer';
}

export const REMINDER_CONFIGS: ReminderConfig[] = [
  // ---- Admin Reminders ----
  {
    type: ReminderType.ADMIN_DAY_BEFORE,
    timing: { mode: 'before', offsetMs: HOURS(24) },
    messageTemplate: 'admin_day_before',
    target: 'admin',
  },
  {
    type: ReminderType.ADMIN_SAME_DAY,
    timing: { mode: 'before', offsetMs: HOURS(1) },
    messageTemplate: 'admin_same_day',
    target: 'admin',
  },

  // ---- Customer Reminders ----
  {
    type: ReminderType.CUSTOMER_DAY_BEFORE,
    timing: { mode: 'before', offsetMs: HOURS(24) },
    messageTemplate: 'customer_day_before',
    target: 'customer',
  },
  {
    type: ReminderType.CUSTOMER_MORNING,
    timing: { mode: 'fixed_time', hour: 8, minute: 0 },
    messageTemplate: 'customer_morning',
    target: 'customer',
  },
  {
    type: ReminderType.CUSTOMER_SAME_DAY,
    timing: { mode: 'before', offsetMs: HOURS(2) },
    messageTemplate: 'customer_same_day',
    target: 'customer',
  },
  {
    type: ReminderType.CUSTOMER_1_HOUR,
    timing: { mode: 'before', offsetMs: HOURS(1) },
    messageTemplate: 'customer_1_hour',
    target: 'customer',
  },
];

// ============================
// Scheduling Constants
// ============================

/** Only schedule reminders that fall within this window from now */
export const ROLLING_WINDOW_MS = HOURS(48);

/** Default business hours for clamping reminder delivery */
export const DEFAULT_DELIVERY_START = '08:00';
export const DEFAULT_DELIVERY_END = '21:00';
