import type { AppointmentStatus } from '@repo/database';

export interface TimeSlot {
  start: Date;    // UTC
  end: Date;      // UTC
  available: boolean;
}

export interface AvailabilityWindow {
  startTime: string;  // HH:mm in business tz
  endTime: string;
  slotDurationMinutes: number;
  bufferMinutes: number;
}

export interface CreateAppointmentInput {
  customerName: string;
  phoneNumber: string;
  startTimeUtc: Date;
  endTimeUtc: Date;
  timezone?: string;
  notes?: string;
  createdBy?: 'customer' | 'admin';
}

export interface RescheduleInput {
  appointmentId: string;
  newStartTimeUtc: Date;
  newEndTimeUtc: Date;
}

export interface BookingValidationResult {
  valid: boolean;
  reason?: string;
}

export interface SlotQuery {
  date: Date;              // The date to query (in business tz)
  timezone: string;
}

export interface BookingConversationState {
  step: 'ASK_DATE' | 'ASK_TIME' | 'ASK_NAME' | 'CONFIRM' | 'DONE' | 'CANCEL_CONFIRM' | 'RESCHEDULE_DATE' | 'RESCHEDULE_TIME' | 'EXISTING_APPOINTMENT';
  preferredDate?: string;   // YYYY-MM-DD
  selectedSlot?: { start: string; end: string }; // ISO strings
  appointmentId?: string;   // For reschedule/cancel
  customerName?: string;
  reservationKey?: string;  // Redis key for temp hold
  expiresAt?: number;       // Unix ms
  failedAttempts?: number;  // Track consecutive parse failures for stuck-loop exit
}

export interface AppointmentWithReminders {
  id: string;
  customerName: string;
  phoneNumber: string;
  startTimeUtc: Date;
  endTimeUtc: Date;
  timezone: string;
  status: AppointmentStatus;
  notes: string | null;
  googleEventId: string | null;
  calendarSyncStatus: string;
  createdBy: string;
  createdAt: Date;
  reminders: {
    id: string;
    reminderType: string;
    scheduledFor: Date;
    status: string;
    sentAt: Date | null;
  }[];
}

export interface BookingMetrics {
  totalBookings: number;
  todayBookings: number;
  upcomingBookings: number;
  cancelledCount: number;
  noShowCount: number;
  completedCount: number;
  remindersSent: number;
  remindersFailed: number;
  calendarSyncFailures: number;
}

// ============================
// Interactive Message Types
// ============================

export type BookingResponse =
  | { type: 'text'; text: string }
  | { type: 'buttons'; body: string; buttons: { id: string; text: string }[]; footer?: string }
  | { type: 'list'; body: string; buttonText: string; sections: BookingListSection[]; footer?: string; title?: string };

export interface BookingListSection {
  title: string;
  rows: { id: string; title: string; description?: string }[];
}
