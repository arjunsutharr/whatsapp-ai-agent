import { z } from 'zod';

// ============================================
// Auth Validators
// ============================================

export const loginSchema = z.object({
  password: z.string().min(1, 'Password is required'),
});

// ============================================
// Chat Validators
// ============================================

export const updateChatSchema = z.object({
  status: z.enum(['AI_ACTIVE', 'HUMAN_ACTIVE', 'PAUSED', 'RESOLVED']).optional(),
  notes: z.string().max(5000).optional().nullable(),
  tags: z.array(z.string().max(50)).max(20).optional(),
  shadowMode: z.boolean().optional(),
  aiPausedUntil: z.string().datetime().optional().nullable(),
});

export const sendMessageSchema = z.object({
  content: z.string().min(1).max(4096),
});

// ============================================
// Settings Validators
// ============================================

export const updateSettingsSchema = z.object({
  aiGloballyEnabled: z.boolean().optional(),
  emergencyPauseAll: z.boolean().optional(),
  systemPrompt: z.string().min(10).max(10000).optional(),
  maxContextMessages: z.number().int().min(5).max(100).optional(),
  autoHandoffEnabled: z.boolean().optional(),
  typingDelayMin: z.number().int().min(500).max(10000).optional(),
  typingDelayMax: z.number().int().min(1000).max(15000).optional(),
  typingDelayVariance: z.number().int().min(0).max(3000).optional(),
  cooldownMs: z.number().int().min(0).max(30000).optional(),
  aiModel: z.string().min(1).max(100).optional(),
  aiTimeoutMs: z.number().int().min(5000).max(120000).optional(),
  aiConfidenceThreshold: z.number().min(0).max(1).optional(),
  aiResponseMaxLength: z.number().int().min(100).max(2000).optional(),
  batchWindowMs: z.number().int().min(1000).max(10000).optional(),
  warmupDelayMs: z.number().int().min(0).max(60000).optional(),
  staleResetHours: z.number().int().min(1).max(168).optional(),
  quietHoursEnabled: z.boolean().optional(),
  quietHoursStart: z.string().regex(/^\d{2}:\d{2}$/).optional().nullable(),
  quietHoursEnd: z.string().regex(/^\d{2}:\d{2}$/).optional().nullable(),
  quietHoursTimezone: z.string().max(50).optional(),
  businessHoursEnabled: z.boolean().optional(),
  businessHoursStart: z.string().regex(/^\d{2}:\d{2}$/).optional().nullable(),
  businessHoursEnd: z.string().regex(/^\d{2}:\d{2}$/).optional().nullable(),
  messageRetentionDays: z.number().int().min(7).max(365).optional(),
  shadowModeEnabled: z.boolean().optional(),
  maxQueuedPerChat: z.number().int().min(1).max(20).optional(),
  customerRateLimitPerMin: z.number().int().min(1).max(60).optional(),
  dailyTokenBudget: z.number().int().min(0).optional(),
  dailyCostBudgetCents: z.number().int().min(0).optional(),
  pipelineTimeoutMs: z.number().int().min(10000).max(120000).optional(),
});

// ============================================
// Business Profile Validators
// ============================================

export const updateBusinessProfileSchema = z.object({
  businessName: z.string().min(1).max(200).optional(),
  tone: z.string().min(1).max(500).optional(),
  supportContact: z.string().max(200).optional().nullable(),
  escalationMessage: z.string().min(1).max(1000).optional(),
  supportedLanguages: z.array(z.string().max(10)).min(1).max(20).optional(),
  policies: z.record(z.unknown()).optional().nullable(),
});

// ============================================
// Knowledge Validators
// ============================================

export const createKnowledgeSchema = z.object({
  category: z.string().min(1).max(50),
  question: z.string().min(1).max(1000),
  answer: z.string().min(1).max(5000),
  keywords: z.array(z.string().max(100)).max(20).optional(),
  language: z.string().max(10).optional(),
  priority: z.number().int().min(0).max(100).optional(),
});

export const updateKnowledgeSchema = createKnowledgeSchema.partial().extend({
  enabled: z.boolean().optional(),
});

// ============================================
// Feature Flag Validators
// ============================================

export const updateFeatureFlagSchema = z.object({
  enabled: z.boolean(),
});

// ============================================
// Query Validators
// ============================================

export const paginationSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

export const chatListQuerySchema = paginationSchema.extend({
  search: z.string().max(100).optional(),
  status: z.enum(['AI_ACTIVE', 'HUMAN_ACTIVE', 'PAUSED', 'RESOLVED']).optional(),
  hasUnread: z.coerce.boolean().optional(),
});

export const auditLogQuerySchema = paginationSchema.extend({
  action: z.string().max(50).optional(),
  startDate: z.string().datetime().optional(),
  endDate: z.string().datetime().optional(),
});

// ============================================
// Booking Validators
// ============================================

export const createAppointmentSchema = z.object({
  customerName: z.string().min(2, 'Name too short').max(100, 'Name too long'),
  phoneNumber: z.string().min(10).max(15),
  startTimeUtc: z.string().datetime('Invalid start time'),
  endTimeUtc: z.string().datetime('Invalid end time'),
  timezone: z.string().max(50).optional(),
  notes: z.string().max(500).optional().nullable(),
  createdBy: z.string().max(50).optional(),
});

export const updateAppointmentStatusSchema = z.object({
  status: z.enum(['PENDING', 'CONFIRMED', 'CANCELLED', 'COMPLETED', 'NO_SHOW']),
});

export const rescheduleAppointmentSchema = z.object({
  startTimeUtc: z.string().datetime('Invalid start time'),
  endTimeUtc: z.string().datetime('Invalid end time'),
});

export const blockSlotSchema = z.object({
  startTimeUtc: z.string().datetime('Invalid start time'),
  endTimeUtc: z.string().datetime('Invalid end time'),
  reason: z.string().max(200).optional(),
});
