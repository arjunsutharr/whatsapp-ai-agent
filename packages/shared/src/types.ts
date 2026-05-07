// ============================================
// AI Provider Types
// ============================================

export interface AIProvider {
  name: string;
  generateResponse(params: GenerateParams): Promise<AIResponse>;
  isAvailable(): Promise<boolean>;
}

export interface GenerateParams {
  messages: ConversationMessage[];
  systemPrompt: string;
  model: string;
  timeoutMs: number;
  maxOutputLength?: number;
}

export interface AIResponse {
  content: string;
  promptTokens: number;
  completionTokens: number;
  model: string;
  provider: string;
  confidence: number;
  finishReason: string;
}

export interface ConversationMessage {
  role: 'user' | 'assistant' | 'system';
  content: string;
  timestamp?: Date;
}

// ============================================
// Intent Classification
// ============================================

export type IntentClass =
  | 'greeting'
  | 'faq'
  | 'booking'
  | 'pricing'
  | 'refund'
  | 'complaint'
  | 'escalation'
  | 'spam'
  | 'general'
  | 'human_support';

export interface IntentResult {
  intent: IntentClass;
  confidence: number;
  keywords: string[];
}

// ============================================
// Handoff Types
// ============================================

export interface HandoffResult {
  shouldHandoff: boolean;
  reason: string;
  confidence: number;
}

export interface HandoffSummary {
  customerPhone: string;
  language: string;
  topic: string;
  mood: string;
  keyDetails: string;
  recentMessages: string;
}

// ============================================
// Pipeline Types
// ============================================

export interface PipelineContext {
  chatId: string;
  phoneNumber: string;
  incomingText: string;
  correlationId: string;
  messages: ConversationMessage[];
  intent?: IntentResult;
  knowledgeContext?: string;
  cachedResponse?: string;
  aiResponse?: AIResponse;
  confidence?: number;
  sanitizedResponse?: string;
  isDraft?: boolean;
  timings: StepTiming[];
  halted?: boolean;
  haltReason?: string;
  aiDisabledReason?: string;
}

export interface PipelineResult {
  success: boolean;
  response?: string;
  halted: boolean;
  haltReason?: string;
  timings: StepTiming[];
  isDraft: boolean;
  aiDisabledReason?: string;
}

export interface StepTiming {
  step: string;
  durationMs: number;
  skipped?: boolean;
  skipReason?: string;
}

export interface PipelineStepConfig {
  step: string;
  enabled: boolean;
  featureFlag?: string | null;
  timeoutMs: number;
}

export interface PipelineStep {
  name: string;
  execute(ctx: PipelineContext): Promise<StepResult>;
}

export interface StepResult {
  halt: boolean;
  haltReason?: string;
  updates?: Partial<PipelineContext>;
}

// ============================================
// Notification Types
// ============================================

export type NotificationSeverity = 'info' | 'warning' | 'critical';

export type NotificationEventType =
  | 'handoff_triggered'
  | 'budget_warning'
  | 'budget_exceeded'
  | 'circuit_breaker_open'
  | 'circuit_breaker_closed'
  | 'session_error'
  | 'emergency_pause'
  | 'abuse_detected';

export interface NotificationEvent {
  type: NotificationEventType;
  chatId?: string;
  message: string;
  severity: NotificationSeverity;
  timestamp: Date;
}

export interface NotificationProvider {
  name: string;
  send(event: NotificationEvent): Promise<void>;
}

// ============================================
// SSE Event Types
// ============================================

export type SSEEventType =
  | 'chat:new'
  | 'chat:updated'
  | 'chat:escalation'
  | 'message:new'
  | 'draft:new'
  | 'takeover:triggered'
  | 'connection:status'
  | 'budget:warning'
  | 'circuit:status'
  | 'ai:error'
  | 'whatsapp:qr';

export interface SSEEvent {
  type: SSEEventType;
  data: unknown;
  timestamp: Date;
}

// ============================================
// API Response Types
// ============================================

export interface ApiResponse<T = unknown> {
  success: boolean;
  data?: T;
  error?: string;
  message?: string;
}

export interface PaginatedResponse<T> extends ApiResponse<T[]> {
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

// ============================================
// Dashboard Stats
// ============================================

export interface DashboardStats {
  totalChats: number;
  activeChats24h: number;
  aiActiveChats: number;
  humanActiveChats: number;
  pausedChats: number;
  resolvedChats: number;
  messagesToday: number;
  avgResponseTimeMs: number;
  tokenUsageToday: number;
  costToday: number;
}

export interface ConnectionStatus {
  whatsapp: 'connected' | 'reconnecting' | 'warming' | 'disconnected';
  database: 'connected' | 'disconnected';
  redis: 'connected' | 'disconnected';
  warming: boolean;
}

// ============================================
// Queue Types
// ============================================

export enum QueuePriority {
  CRITICAL = 1,
  HIGH = 2,
  NORMAL = 3,
  LOW = 4,
}

export interface QueueHealth {
  pending: number;
  active: number;
  failed: number;
  delayed: number;
  deadLetterSize: number;
}
