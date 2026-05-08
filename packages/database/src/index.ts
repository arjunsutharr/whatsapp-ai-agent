export { PrismaClient } from '@prisma/client';
export type {
  Chat,
  Message,
  Settings,
  BusinessProfile,
  KnowledgeEntry,
  FallbackTemplate,
  FeatureFlag,
  AiLog,
  AuditLog,
  TokenUsage,
  Appointment,
  AvailabilityRule,
  ExceptionDay,
  BlockedSlot,
  AppointmentReminder,
  GoogleCalendarConfig,
  BookingSettings,
} from '@prisma/client';
export {
  ChatStatus,
  SenderType,
  MessageType,
  AppointmentStatus,
  ReminderType,
  ReminderStatus,
  CalendarSyncStatus,
} from '@prisma/client';

import { PrismaClient } from '@prisma/client';

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined;
};

export const prisma =
  globalForPrisma.prisma ??
  new PrismaClient({
    log: process.env.NODE_ENV === 'development' ? ['error', 'warn'] : ['error'],
  });

if (process.env.NODE_ENV !== 'production') {
  globalForPrisma.prisma = prisma;
}
