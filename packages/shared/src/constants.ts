// ============================================
// Application Constants
// ============================================

export const APP_NAME = 'WhatsApp AI Agent';

// Chat status display labels
export const CHAT_STATUS_LABELS: Record<string, string> = {
  AI_ACTIVE: 'AI Active',
  HUMAN_ACTIVE: 'Human Active',
  PAUSED: 'Paused',
  RESOLVED: 'Resolved',
};

// AI disabled reason labels
export const AI_DISABLED_REASONS: Record<string, string> = {
  quiet_hours: 'Quiet Hours',
  budget: 'Budget Exceeded',
  circuit_breaker: 'AI Service Down',
  manual: 'Manually Paused',
  handoff: 'Human Takeover',
  cooldown: 'Human Cooldown',
  abuse: 'Abuse Detected',
  emergency: 'Emergency Pause',
};

// Sender type labels and colors
export const SENDER_TYPE_CONFIG: Record<string, { label: string; color: string }> = {
  USER: { label: 'Customer', color: '#94a3b8' },
  AI: { label: 'AI', color: '#10b981' },
  HUMAN: { label: 'Human Agent', color: '#3b82f6' },
  SYSTEM: { label: 'System', color: '#f59e0b' },
};

// Intent classifications
export const INTENTS = [
  'greeting',
  'faq',
  'booking',
  'pricing',
  'refund',
  'complaint',
  'escalation',
  'spam',
  'general',
  'human_support',
] as const;

// Cacheable intents (responses can be cached)
export const CACHEABLE_INTENTS = ['greeting', 'faq', 'pricing'] as const;

// Escalation intents (should trigger handoff consideration)
export const ESCALATION_INTENTS = ['refund', 'complaint', 'escalation', 'human_support'] as const;

// Feature flag keys
export const FEATURE_FLAGS = {
  SHADOW_MODE: 'shadow_mode',
  RAG_ENABLED: 'rag_enabled',
  CACHING: 'caching',
  CONFIDENCE_GATING: 'confidence_gating',
  ATTACHMENT_SUPPORT: 'attachment_support',
  LANGUAGE_DETECTION: 'language_detection',
  ABUSE_DETECTION: 'abuse_detection',
} as const;

// Audit log actions
export const AUDIT_ACTIONS = {
  AI_TOGGLED: 'AI_TOGGLED',
  TAKEOVER_ACTIVATED: 'TAKEOVER_ACTIVATED',
  TAKEOVER_RESUMED: 'TAKEOVER_RESUMED',
  SETTINGS_UPDATED: 'SETTINGS_UPDATED',
  KNOWLEDGE_CREATED: 'KNOWLEDGE_CREATED',
  KNOWLEDGE_UPDATED: 'KNOWLEDGE_UPDATED',
  KNOWLEDGE_DELETED: 'KNOWLEDGE_DELETED',
  EMERGENCY_PAUSE: 'EMERGENCY_PAUSE',
  EMERGENCY_RESUME: 'EMERGENCY_RESUME',
  CHAT_STATUS_CHANGED: 'CHAT_STATUS_CHANGED',
  CONTEXT_CLEARED: 'CONTEXT_CLEARED',
  DRAFT_APPROVED: 'DRAFT_APPROVED',
  DRAFT_REJECTED: 'DRAFT_REJECTED',
  FLAG_TOGGLED: 'FLAG_TOGGLED',
  MANUAL_REPLY: 'MANUAL_REPLY',
} as const;

// Fallback template scenarios
export const FALLBACK_SCENARIOS = [
  'outage',
  'low_confidence',
  'budget_exceeded',
  'maintenance',
  'rate_limited',
  'quiet_hours',
  'degraded',
  'business_hours_closed',
] as const;

// Message type labels
export const MESSAGE_TYPE_LABELS: Record<string, string> = {
  TEXT: 'Text',
  IMAGE: 'Image',
  AUDIO: 'Audio',
  VIDEO: 'Video',
  DOCUMENT: 'Document',
  STICKER: 'Sticker',
  LOCATION: 'Location',
  CONTACT: 'Contact',
};

// Rate limiting defaults
export const RATE_LIMITS = {
  LOGIN_MAX_ATTEMPTS: 5,
  LOGIN_WINDOW_MINUTES: 15,
  API_MAX_REQUESTS_PER_MINUTE: 100,
  GLOBAL_MAX_MESSAGES_PER_MINUTE: 30,
  GLOBAL_MAX_MESSAGES_PER_DAY: 1000,
} as const;

// Circuit breaker states
export const CIRCUIT_STATES = {
  CLOSED: 'CLOSED',
  OPEN: 'OPEN',
  HALF_OPEN: 'HALF_OPEN',
} as const;

// WhatsApp JIDs to ignore
export const IGNORED_JIDS = [
  'status@broadcast',
  'broadcast',
] as const;

// ============================================
// AI Optimization Constants
// ============================================

// Context window — dynamic sizing
export const MAX_CONTEXT_MESSAGES = 5;          // Default for normal conversations
export const ESCALATION_CONTEXT_MESSAGES = 10;  // Expanded for escalations / active support

// Multilingual static greeting responses (pre-authored, no AI needed)
// Branded for Spanda Wellness — warm, engaging, journey-oriented
export const GREETING_RESPONSES: Record<string, string[]> = {
  en: [
    'Hello! 🙏 Welcome to Spanda Wellness. I\'m Spanda Assistant, here to help you on your wellness journey. How may I assist you today?',
    'Hi there! 👋 Welcome to Spanda Wellness. Whether it\'s yoga, meditation, or wellness guidance — I\'m here to help. What can I do for you?',
    'Namaste! 🌿 Welcome to Spanda Wellness. I\'m your wellness assistant — feel free to ask about our classes, programs, or anything else. How can I help?',
  ],
  hi: [
    'नमस्ते! 🙏 स्पंदा वेलनेस में आपका स्वागत है। मैं स्पंदा असिस्टेंट हूँ, आपकी वेलनेस यात्रा में मदद के लिए। बताइए, कैसे सहायता करें?',
    'नमस्कार! 🌿 स्पंदा वेलनेस में आपका स्वागत है। योग, ध्यान, या किसी भी जानकारी के लिए पूछें — मैं यहाँ हूँ आपकी मदद के लिए!',
    'हैलो! 👋 स्पंदा वेलनेस में आपका स्वागत है। कक्षाओं, कार्यक्रमों, या किसी भी सवाल के लिए बेझिझक पूछें। कैसे मदद कर सकते हैं?',
  ],
  'hi-Latn': [
    'Namaste! 🙏 Spanda Wellness mein aapka swagat hai. Main Spanda Assistant hoon, aapki wellness journey mein madad ke liye. Kaise help kar sakti hoon?',
    'Hello! 🌿 Spanda Wellness mein welcome hai. Yoga, meditation, ya koi bhi jaankari chahiye — bataiye, kaise madad karein?',
    'Hi! 👋 Spanda Wellness mein aapka swagat hai. Classes, programs, ya kuch bhi poochna ho — main yahan hoon. Kaise help karein?',
  ],
};

// Reasons why AI generation was skipped
export const AI_SKIP_REASONS = {
  STATIC: 'static',             // Answered by static responder (greeting/FAQ)
  CACHE_HIT: 'cache',           // Answered from response cache
  LOW_CONFIDENCE: 'low_confidence',
  QUIET_HOURS: 'quiet_hours',
  EMERGENCY_PAUSE: 'emergency',
  QUOTA_EXHAUSTED: 'quota',
  SPAM: 'spam',
  RATE_LIMITED: 'rate_limited',
} as const;

// Conversation modes for prompt routing
export const CONVERSATION_MODES = {
  FAQ: 'faq',
  BOOKING: 'booking',
  SUPPORT: 'support',
  ESCALATION: 'escalation',
} as const;

// Spam/garbage patterns — skip AI entirely
export const SPAM_PATTERNS = [
  /^(.)\1{4,}$/,                         // Repeated single character: "aaaaa"
  /^[😀-🙏🌀-🗿🚀-🛿🤀-🧿]{3,}$/u,    // 3+ emojis only
  /^[\s\u200B\u200C\u200D\uFEFF]+$/,    // Whitespace/zero-width only
  /^[.!?,;:]{2,}$/,                      // Punctuation spam
  /^(ha|lol|haha|hehe|ok|hmm|k){3,}$/i, // Repeated filler words
] as const;
