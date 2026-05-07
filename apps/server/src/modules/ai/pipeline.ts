import { AIService, PromptComposer, ResponseSanitizer } from "@repo/ai";
import { ChatStatus, prisma, SenderType } from "@repo/database";
import type { ConversationMessage, StepTiming } from "@repo/shared";
import { ESCALATION_INTENTS } from "@repo/shared";
import { calculateTypingDelay, sleep } from "../../infra/delay.js";
import { createCorrelationLogger } from "../../infra/logger.js";
import { ChatMutex } from "../../infra/mutex.js";
import type { SSEManager } from "../api/sse/event-emitter.js";
import { KnowledgeRetriever } from "../knowledge/retriever.js";
import type { WhatsAppClient } from "../whatsapp/client.js";

interface PipelineDeps {
  aiService: AIService;
  promptComposer: PromptComposer;
  sanitizer: ResponseSanitizer;
  mutex: ChatMutex;
  knowledgeRetriever: KnowledgeRetriever;
  getWhatsAppClient: () => WhatsAppClient;
  sseManager: SSEManager;
  cooldowns: Map<string, number>;
}

// Maximum age for cooldown entries before cleanup (1 hour)
const COOLDOWN_MAX_AGE_MS = 3600000;
// Summarize after this many messages
const SUMMARIZE_AFTER_MESSAGES = 30;

/**
 * Sequential AI pipeline that processes incoming messages through
 * a series of checks and transformations.
 *
 * Flow: Gate Check → Build Context → Detect Language → Knowledge Retrieval
 *       → Generate → Intent Check → Sanitize → Deliver → Store + Log
 */
export function createPipeline(deps: PipelineDeps) {
  return async function processPipeline(
    chatId: string,
    text: string,
    correlationId: string,
  ): Promise<void> {
    const { logger: log } = createCorrelationLogger("pipeline", correlationId);
    const timings: StepTiming[] = [];
    const pipelineStart = Date.now();

    // ===== STEP 1: Acquire Mutex =====
    let t = Date.now();
    const acquired = await deps.mutex.acquireWithWait(chatId, 30000);
    timings.push({ step: "mutex", durationMs: Date.now() - t });

    if (!acquired) {
      log.warn({ chatId }, "Could not acquire mutex — skipping");
      return;
    }

    try {
      // ===== STEP 2: Load shared data (once) =====
      t = Date.now();
      const [settings, chat, profile] = await Promise.all([
        prisma.settings.findUnique({ where: { id: "default" } }),
        prisma.chat.findUnique({ where: { id: chatId } }),
        prisma.businessProfile.findUnique({ where: { id: "default" } }),
      ]);
      timings.push({ step: "load-data", durationMs: Date.now() - t });

      if (!settings) {
        log.warn({ chatId }, "No settings found — skipping");
        return;
      }
      if (!chat) {
        log.warn({ chatId }, "Chat not found — skipping");
        return;
      }

      // ===== STEP 3: Gate Checks =====
      t = Date.now();
      const gateResult = gateCheck(chat, settings, chatId, deps.cooldowns);
      timings.push({ step: "gate-check", durationMs: Date.now() - t });

      if (gateResult.halt) {
        log.info(
          { chatId, reason: gateResult.reason },
          "Pipeline halted at gate check",
        );
        return;
      }

      // Budget check (requires async DB query — separate from sync gate checks)
      if (settings.dailyTokenBudget > 0) {
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        const usage = await prisma.tokenUsage.findUnique({
          where: { date: today },
        });
        if (usage && usage.totalTokens >= settings.dailyTokenBudget) {
          log.info({ chatId }, "Pipeline halted: budget exceeded");
          return;
        }
      }

      // ===== STEP 4: Language Detection =====
      t = Date.now();
      const detectedLang = detectLanguage(text);
      if (detectedLang && chat.language !== detectedLang) {
        await prisma.chat.update({
          where: { id: chatId },
          data: { language: detectedLang },
        });
      }
      const effectiveLang = detectedLang || chat.language || undefined;
      timings.push({ step: "language-detect", durationMs: Date.now() - t });

      // ===== STEP 5: Build Conversation Context =====
      t = Date.now();

      // Check for context-clear marker — only load messages after it
      const contextClearMarker = await prisma.message.findFirst({
        where: { chatId, senderType: SenderType.SYSTEM, content: '--- CONTEXT CLEARED ---' },
        orderBy: { createdAt: 'desc' },
        select: { createdAt: true },
      });

      const recentMessages = await prisma.message.findMany({
        where: {
          chatId,
          ...(contextClearMarker ? { createdAt: { gt: contextClearMarker.createdAt } } : {}),
        },
        orderBy: { createdAt: "desc" },
        take: settings.maxContextMessages || 20,
      });

      // Filter out SYSTEM messages and map roles correctly
      const contextMessages: ConversationMessage[] = recentMessages
        .reverse()
        .filter((m) => m.senderType !== SenderType.SYSTEM)
        .map((m) => ({
          role:
            m.senderType === SenderType.USER
              ? ("user" as const)
              : ("assistant" as const),
          content: m.content,
          timestamp: m.createdAt,
        }));

      // Prepend conversation summary if available
      if (chat.conversationSummary) {
        contextMessages.unshift({
          role: "user",
          content: `[Previous conversation summary: ${chat.conversationSummary}]`,
        });
      }

      // Add the new user message
      contextMessages.push({ role: "user", content: text });

      // Build structured system prompt
      const systemPromptBase = deps.promptComposer.compose({
        coreRules:
          settings.systemPrompt || "You are a helpful business assistant.",
        businessContext: profile
          ? deps.promptComposer.buildBusinessContext(profile)
          : "",
        safetyRules: deps.promptComposer.buildSafetyRules(),
        languageRule: effectiveLang
          ? deps.promptComposer.buildLanguageRule(effectiveLang)
          : undefined,
        memorySummary: chat.conversationSummary || undefined,
      });
      timings.push({ step: "build-context", durationMs: Date.now() - t });

      // ===== STEP 6: Knowledge Retrieval (lightweight RAG) =====
      t = Date.now();
      const knowledge = await deps.knowledgeRetriever.retrieve(text);
      timings.push({ step: "knowledge-retrieval", durationMs: Date.now() - t });

      // Augment system prompt with retrieved knowledge
      let systemPrompt = systemPromptBase;
      if (knowledge.context) {
        systemPrompt += `\n\n## Verified Business Information\n${knowledge.context}`;
        systemPrompt += `\n\n## IMPORTANT\n${deps.promptComposer.buildGroundingRule()}`;
        log.debug(
          { chatId, knowledgeCount: knowledge.entries.length },
          "Knowledge injected",
        );
      }

      // ===== STEP 7: Generate AI Response =====
      t = Date.now();
      const aiResponse = await deps.aiService.generate({
        messages: contextMessages,
        systemPrompt,
        model: settings.aiModel || "gemini-2.5-flash",
        timeoutMs: settings.aiTimeoutMs || 30000,
        maxOutputLength: settings.aiResponseMaxLength || 500,
      });
      timings.push({ step: "generate", durationMs: Date.now() - t });

      // Check if AI generation failed (fallback response)
      if (aiResponse.finishReason === "ERROR") {
        log.warn(
          { chatId },
          "AI generation failed — sending fallback, keeping AI active",
        );

        const fallback = await prisma.fallbackTemplate.findUnique({
          where: { scenario: "outage" },
        });
        if (fallback?.enabled) {
          aiResponse.content = fallback.message;
        }
        deps.sseManager.broadcast("ai:error", {
          chatId,
          reason: "AI generation failed — will retry on next message",
        });
      }

      // ===== STEP 8: Intent Detection + Escalation Check =====
      t = Date.now();
      const detectedIntent = detectIntent(text, aiResponse.content);
      const isEscalation = ESCALATION_INTENTS.includes(detectedIntent as any);

      if (isEscalation && aiResponse.finishReason !== "ERROR") {
        log.info(
          { chatId, intent: detectedIntent },
          "Escalation intent detected",
        );
        deps.sseManager.broadcast("chat:escalation", {
          chatId,
          intent: detectedIntent,
          userMessage: text,
        });
      }

      // ===== STEP 9: Confidence Check =====
      const confidenceThreshold = settings.aiConfidenceThreshold || 0.7;
      if (
        aiResponse.confidence < confidenceThreshold &&
        aiResponse.finishReason !== "ERROR"
      ) {
        log.info(
          { chatId, confidence: aiResponse.confidence, intent: detectedIntent },
          "Low confidence response",
        );
      }
      timings.push({ step: "intent-confidence", durationMs: Date.now() - t });

      // ===== STEP 10: Sanitize Response =====
      t = Date.now();
      const sanitized = deps.sanitizer.sanitize(aiResponse.content);
      timings.push({ step: "sanitize", durationMs: Date.now() - t });

      if (!sanitized) {
        log.warn({ chatId }, "Sanitized response is empty — skipping");
        return;
      }

      // ===== STEP 11: Deliver (typing delay + send) =====
      t = Date.now();
      const waClient = deps.getWhatsAppClient();
      const sock = waClient.getSocket();
      if (sock && waClient.isReady()) {
        const jid = chat.remoteJid || `${chat.phoneNumber}@s.whatsapp.net`;

        const delayMs = calculateTypingDelay(sanitized, {
          minMs: settings.typingDelayMin || 1500,
          maxMs: settings.typingDelayMax || 5000,
          varianceMs: settings.typingDelayVariance || 500,
        });

        await sock.sendPresenceUpdate("composing", jid);
        await sleep(delayMs);
        await sock.sendPresenceUpdate("available", jid);

        await sock.sendMessage(jid, { text: sanitized });
        log.info(
          { chatId, delayMs, responseLength: sanitized.length },
          "Message sent",
        );
      }
      timings.push({ step: "deliver", durationMs: Date.now() - t });

      // ===== STEP 12: Store + Log =====
      t = Date.now();

      // Store AI message
      await prisma.message.create({
        data: {
          chatId,
          senderType: SenderType.AI,
          content: sanitized,
          tokensUsed: aiResponse.promptTokens + aiResponse.completionTokens,
          confidence: aiResponse.confidence,
          intentClass: detectedIntent,
        },
      });

      // Update chat
      await prisma.chat.update({
        where: { id: chatId },
        data: {
          lastMessage: sanitized,
          lastMessageAt: new Date(),
          lastActivityAt: new Date(),
        },
      });

      // AI log with pipeline timings
      await prisma.aiLog.create({
        data: {
          chatId,
          responseTime: Date.now() - pipelineStart,
          promptTokens: aiResponse.promptTokens,
          completionTokens: aiResponse.completionTokens,
          model: aiResponse.model,
          provider: aiResponse.provider,
          confidence: aiResponse.confidence,
          intentClass: detectedIntent,
          success: aiResponse.finishReason !== "ERROR",
          pipelineTimings: timings as any,
        },
      });

      // Update daily token usage
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      await prisma.tokenUsage.upsert({
        where: { date: today },
        update: {
          totalTokens: {
            increment: aiResponse.promptTokens + aiResponse.completionTokens,
          },
          requestCount: { increment: 1 },
        },
        create: {
          date: today,
          totalTokens: aiResponse.promptTokens + aiResponse.completionTokens,
          requestCount: 1,
        },
      });

      // Set cooldown + periodic cleanup
      deps.cooldowns.set(chatId, Date.now());
      cleanupCooldowns(deps.cooldowns);

      timings.push({ step: "store-log", durationMs: Date.now() - t });

      // ===== STEP 13: Conversation Summarization (async, non-blocking) =====
      const totalMessages = recentMessages.length + 1;
      if (
        totalMessages >= SUMMARIZE_AFTER_MESSAGES &&
        !chat.conversationSummary
      ) {
        triggerSummarization(
          chatId,
          deps.aiService,
          settings.aiModel || "gemini-2.5-flash",
        ).catch((err) => {
          log.warn(
            { chatId, error: err instanceof Error ? err.message : String(err) },
            "Summarization failed",
          );
        });
      }

      // Emit SSE
      deps.sseManager.broadcast("message:new", {
        chatId,
        senderType: "AI",
        content: sanitized,
        confidence: aiResponse.confidence,
        intent: detectedIntent,
      });

      log.info(
        {
          chatId,
          totalMs: Date.now() - pipelineStart,
          intent: detectedIntent,
          steps: timings,
        },
        "Pipeline complete",
      );
    } finally {
      await deps.mutex.release(chatId);
    }
  };
}

// ===== Helper Functions =====

/**
 * Gate check using pre-loaded chat and settings — no DB queries.
 * Budget check is done separately (async) after this returns.
 */
function gateCheck(
  chat: {
    status: string;
    aiPausedUntil: Date | null;
    humanCooldownUntil: Date | null;
  },
  settings: {
    emergencyPauseAll: boolean;
    aiGloballyEnabled: boolean;
    quietHoursEnabled: boolean;
    quietHoursStart: string | null;
    quietHoursEnd: string | null;
    quietHoursTimezone: string;
    cooldownMs: number;
    dailyTokenBudget: number;
  },
  chatId: string,
  cooldowns: Map<string, number>,
): { halt: boolean; reason?: string } {
  if (settings.emergencyPauseAll) {
    return { halt: true, reason: "emergency_pause" };
  }

  if (!settings.aiGloballyEnabled) {
    return { halt: true, reason: "ai_globally_disabled" };
  }

  if (chat.status !== ChatStatus.AI_ACTIVE) {
    return { halt: true, reason: `chat_status_${chat.status}` };
  }

  if (chat.aiPausedUntil && new Date() < chat.aiPausedUntil) {
    return { halt: true, reason: "ai_paused_temporarily" };
  }

  if (chat.humanCooldownUntil && new Date() < chat.humanCooldownUntil) {
    return { halt: true, reason: "human_cooldown" };
  }

  if (
    settings.quietHoursEnabled &&
    settings.quietHoursStart &&
    settings.quietHoursEnd
  ) {
    const isQuiet = isInQuietHours(
      settings.quietHoursStart,
      settings.quietHoursEnd,
      settings.quietHoursTimezone,
    );
    if (isQuiet) {
      return { halt: true, reason: "quiet_hours" };
    }
  }

  // In-memory cooldown check
  const lastReply = cooldowns.get(chatId);
  if (lastReply && Date.now() - lastReply < settings.cooldownMs) {
    return { halt: true, reason: "cooldown" };
  }

  return { halt: false };
}

function isInQuietHours(start: string, end: string, timezone: string): boolean {
  try {
    const now = new Date();
    const formatter = new Intl.DateTimeFormat("en-US", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
      timeZone: timezone,
    });
    const currentTime = formatter.format(now);

    if (start <= end) {
      return currentTime >= start && currentTime < end;
    } else {
      return currentTime >= start || currentTime < end;
    }
  } catch {
    return false;
  }
}

/**
 * Lightweight keyword-based intent detection.
 * Runs on both user message and AI response to catch escalation triggers.
 */
function detectIntent(userMessage: string, aiResponse: string): string {
  const text = userMessage.toLowerCase();

  // Escalation / human support
  const escalationPatterns = [
    /\b(talk|speak|connect)\b.*(human|person|agent|someone|team|manager)/,
    /\b(customer\s*(care|service|support))\b/,
    /\b(real\s*person|not\s*a?\s*bot)\b/,
    /\b(insaan|vyakti|kisi\s*se\s*baat)\b/,
  ];
  if (escalationPatterns.some((p) => p.test(text))) return "human_support";

  // Complaint
  const complaintPatterns = [
    /\b(complaint|complain|worst|terrible|horrible|pathetic|disgusting)\b/,
    /\b(very\s*(bad|poor|disappointing)|not\s*happy|waste\s*of)\b/,
    /\b(shikayat|bura|ghatiya|bekar)\b/,
  ];
  if (complaintPatterns.some((p) => p.test(text))) return "complaint";

  // Refund
  const refundPatterns = [
    /\b(refund|money\s*back|cancel\s*(my|the)?\s*(plan|subscription|membership)|charg(e|ed)\s*wrong)\b/,
    /\b(paisa\s*wapas|vapas|cancel)\b/,
  ];
  if (refundPatterns.some((p) => p.test(text))) return "refund";

  // Pricing
  if (
    /\b(price|cost|fee|charge|kitna|paisa|rupee|subscription|plan)\b/.test(text)
  )
    return "pricing";

  // Booking / scheduling
  if (
    /\b(book|join|register|enroll|slot|batch|schedule|timing|samay)\b/.test(
      text,
    )
  )
    return "booking";

  // Greeting
  if (
    /^(hi|hello|hey|namaste|namaskar|good\s*(morning|evening|afternoon))\b/i.test(
      text,
    ) &&
    text.split(/\s+/).length <= 4
  )
    return "greeting";

  // FAQ
  if (
    /\b(what|who|how|where|when|why|tell\s*me|kya|kaun|kaise|kahan)\b/.test(
      text,
    )
  )
    return "faq";

  return "general";
}

/**
 * Fast inline language detection from message text.
 * Detects: English, Hindi (Devanagari), Hinglish (Hindi in Latin script).
 */
function detectLanguage(text: string): string | null {
  if (!text || text.trim().length < 2) return null;

  const cleaned = text.trim();

  // Check for Devanagari script → Hindi
  const devanagariChars = (cleaned.match(/[\u0900-\u097F]/g) || []).length;
  const totalChars = cleaned.replace(/\s/g, "").length;

  if (totalChars === 0) return null;

  const devanagariRatio = devanagariChars / totalChars;

  if (devanagariRatio > 0.3) return "hi";

  // Check for Hinglish — Hindi words written in Latin script
  const hinglishWords = new Set([
    "hai",
    "hain",
    "ho",
    "hoga",
    "hogi",
    "tha",
    "thi",
    "the",
    "kya",
    "kaise",
    "kab",
    "kahan",
    "kaun",
    "kitna",
    "kitne",
    "kitni",
    "mein",
    "mujhe",
    "mera",
    "meri",
    "mere",
    "aap",
    "aapka",
    "aapke",
    "aapki",
    "tum",
    "tumhara",
    "yeh",
    "woh",
    "ye",
    "wo",
    "isko",
    "usko",
    "ka",
    "ke",
    "ki",
    "ko",
    "se",
    "par",
    "pe",
    "ne",
    "aur",
    "ya",
    "lekin",
    "agar",
    "toh",
    "bhi",
    "sirf",
    "hum",
    "humara",
    "unka",
    "unke",
    "unki",
    "nahi",
    "nahin",
    "mat",
    "naa",
    "karo",
    "kare",
    "karenge",
    "karega",
    "karegi",
    "karna",
    "batao",
    "bataiye",
    "bataye",
    "bhejo",
    "bhejiye",
    "bhejdo",
    "chahiye",
    "chahte",
    "chahti",
    "chahunga",
    "accha",
    "achha",
    "theek",
    "thik",
    "sahi",
    "namaste",
    "namaskar",
    "dhanyavaad",
    "shukriya",
    "ji",
    "jee",
    "haan",
    "zaroor",
    "bilkul",
    "paisa",
    "rupee",
    "rupaye",
    "samay",
    "din",
    "raat",
    "subah",
    "shaam",
    "yoga",
    "pranayam",
    "dhyan",
    "asan",
    "asana",
  ]);

  const words = cleaned
    .toLowerCase()
    .replace(/[^\w\s]/g, "")
    .split(/\s+/);
  const hinglishCount = words.filter((w) => hinglishWords.has(w)).length;

  if (hinglishCount >= 2 || (words.length <= 3 && hinglishCount >= 1)) {
    return "hi-Latn";
  }

  // Default to English for Latin script messages
  const latinChars = (cleaned.match(/[a-zA-Z]/g) || []).length;
  if (latinChars / totalChars > 0.5) return "en";

  return null;
}

/**
 * Periodically purge cooldown entries older than COOLDOWN_MAX_AGE_MS.
 * Runs inline but is cheap — only iterates when map > 100 entries.
 */
function cleanupCooldowns(cooldowns: Map<string, number>): void {
  if (cooldowns.size < 100) return;

  const cutoff = Date.now() - COOLDOWN_MAX_AGE_MS;
  for (const [chatId, timestamp] of cooldowns) {
    if (timestamp < cutoff) {
      cooldowns.delete(chatId);
    }
  }
}

/**
 * Trigger conversation summarization in the background.
 * Uses the AI to create a brief summary of the conversation history.
 */
async function triggerSummarization(
  chatId: string,
  aiService: AIService,
  model: string,
): Promise<void> {
  const messages = await prisma.message.findMany({
    where: { chatId, senderType: { not: SenderType.SYSTEM } },
    orderBy: { createdAt: "asc" },
    take: 40,
    select: { senderType: true, content: true },
  });

  if (messages.length < 20) return;

  const transcript = messages
    .map(
      (m) =>
        `${m.senderType === SenderType.USER ? "Customer" : "Assistant"}: ${m.content}`,
    )
    .join("\n");

  const response = await aiService.generate({
    messages: [{ role: "user", content: transcript }],
    systemPrompt:
      "Summarize this conversation in 2-3 sentences. Focus on: what the customer wants, what was discussed, any pending questions or actions. Be factual and concise. Output ONLY the summary.",
    model,
    timeoutMs: 15000,
    maxOutputLength: 200,
  });

  if (response.finishReason !== "ERROR" && response.content) {
    await prisma.chat.update({
      where: { id: chatId },
      data: { conversationSummary: response.content.trim() },
    });
  }
}
