import { AIService, PromptComposer, ResponseSanitizer } from "@repo/ai";
import { ChatStatus, prisma, SenderType } from "@repo/database";
import type { ConversationMessage, IntentClass, StepTiming } from "@repo/shared";
import { ESCALATION_INTENTS, MAX_CONTEXT_MESSAGES, ESCALATION_CONTEXT_MESSAGES, AI_SKIP_REASONS } from "@repo/shared";
import { calculateTypingDelay, calculateIntentDelay, sleep } from "../../infra/delay.js";
import { createCorrelationLogger } from "../../infra/logger.js";
import { ChatMutex } from "../../infra/mutex.js";
import type { SSEManager } from "../api/sse/event-emitter.js";
import { KnowledgeRetriever } from "../knowledge/retriever.js";
import type { WhatsAppClient } from "../whatsapp/client.js";
import { IntentClassifier } from "./intent-classifier.js";
import { StaticResponder } from "./static-responder.js";
import { ResponseCache } from "./response-cache.js";
import { handleBookingMessage } from "../booking/ai-booking-handler.js";
import type Redis from 'ioredis';
import { utcMidnight, getTimePartsInTz } from '../../infra/date-utils.js';

interface PipelineDeps {
  aiService: AIService;
  promptComposer: PromptComposer;
  sanitizer: ResponseSanitizer;
  mutex: ChatMutex;
  knowledgeRetriever: KnowledgeRetriever;
  getWhatsAppClient: () => WhatsAppClient;
  sseManager: SSEManager;
  cooldowns: Map<string, number>;
  intentClassifier: IntentClassifier;
  staticResponder: StaticResponder;
  responseCache: ResponseCache;
  redis: Redis;
}

// Maximum age for cooldown entries before cleanup (1 hour)
const COOLDOWN_MAX_AGE_MS = 3600000;
// Smart summarization: trigger when token estimate exceeds this
const SUMMARY_TOKEN_THRESHOLD = 1500;
// Minimum messages before first summary
const MIN_MESSAGES_FOR_SUMMARY = 15;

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
      let budgetExhausted = false;
      if (settings.dailyTokenBudget > 0) {
        const today = utcMidnight();
        const usage = await prisma.tokenUsage.findUnique({
          where: { date: today },
        });
        if (usage && usage.totalTokens >= settings.dailyTokenBudget) {
          budgetExhausted = true;
          log.info({ chatId }, "Budget exceeded — entering degraded mode (static/cache only)");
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

      // ===== STEP 4.5: Intent Classification (PRE-GENERATION) =====
      t = Date.now();
      const intentResult = await deps.intentClassifier.classifyAsync(text);
      const detectedIntent = intentResult.intent;
      const conversationMode = deps.intentClassifier.inferConversationMode(detectedIntent);

      // Update conversation mode if changed
      if (conversationMode && chat.conversationMode !== conversationMode) {
        await prisma.chat.update({
          where: { id: chatId },
          data: { conversationMode },
        });
      }
      timings.push({ step: "intent-classify", durationMs: Date.now() - t });

      // ===== STEP 4.6: Spam Bypass =====
      if (detectedIntent === 'spam') {
        log.info({ chatId }, "Spam detected — skipping AI");
        await logAiSkip(chatId, detectedIntent, AI_SKIP_REASONS.SPAM, pipelineStart, timings);
        return;
      }

      // ===== STEP 4.65: Booking Intent Intercept =====
      // Route booking intents to the deterministic booking handler instead of AI
      // Check if there's an active booking flow in Redis
      const hasActiveBookingState = deps.redis ? await deps.redis.exists(`booking:conv:${chatId}`) : false;
      if (detectedIntent === 'booking' || hasActiveBookingState) {
        t = Date.now();

        // Check if AI booking is enabled
        const bookingSettings = await prisma.bookingSettings.findUnique({ where: { id: 'default' } });
        const aiBookingEnabled = bookingSettings?.aiBookingEnabled ?? true;

        if (aiBookingEnabled) {
          try {
            const bookingResponse = await handleBookingMessage(
              chatId,
              chat.phoneNumber,
              text,
              chat.customerName,
              deps.redis,
            );

            timings.push({ step: "booking-handler", durationMs: Date.now() - t });

            // null = booking state cleared, fall through to normal AI
            if (!bookingResponse) {
              log.info({ chatId }, "Booking state cleared — falling through to AI");
            } else {

            // Render BookingResponse as formatted text
            // (Baileys doesn't support interactive buttons/lists on regular WhatsApp)
            const waClient = deps.getWhatsAppClient();
            const sock = waClient.getSocket();
            const jid = chat.remoteJid || `${chat.phoneNumber}@s.whatsapp.net`;
            let textForDb: string;

            if (bookingResponse.type === 'buttons') {
              const btnList = bookingResponse.buttons.map((b, i) => `*${i + 1}.* ${b.text}`).join('\n');
              textForDb = `${bookingResponse.body}\n\n${btnList}${bookingResponse.footer ? '\n\n_' + bookingResponse.footer + '_' : ''}`;
            } else if (bookingResponse.type === 'list') {
              const rows = bookingResponse.sections.flatMap(s => s.rows);
              const slotList = rows.map((r, i) => `*${i + 1}.* ${r.title}`).join('\n');
              textForDb = `${bookingResponse.body}\n\n${slotList}${bookingResponse.footer ? '\n\n_' + bookingResponse.footer + '_' : ''}`;
            } else {
              textForDb = bookingResponse.text;
            }

            if (sock && waClient.isReady()) {
              await sock.sendPresenceUpdate("composing", jid);
              await sleep(1000);
              await sock.sendPresenceUpdate("available", jid);
              await sock.sendMessage(jid, { text: textForDb });
            }

            // Store in DB
            await prisma.message.create({
              data: { chatId, senderType: SenderType.AI, content: textForDb },
            });
            await prisma.chat.update({
              where: { id: chatId },
              data: { lastMessage: textForDb.slice(0, 200), lastMessageAt: new Date(), lastActivityAt: new Date(), unreadCount: 0 },
            });

            await logAiSkip(chatId, detectedIntent, 'booking_handler', pipelineStart, timings);

            deps.cooldowns.set(chatId, Date.now());
            cleanupCooldowns(deps.cooldowns);

            deps.sseManager.broadcast("message:new", {
              chatId, senderType: "AI", content: textForDb,
              confidence: 1.0, intent: 'booking',
            });

            log.info({ chatId, totalMs: Date.now() - pipelineStart }, "Pipeline complete (booking)");
            return;
            } // end else (bookingResponse not null)
          } catch (bookingErr: any) {
            log.warn({ chatId, error: bookingErr.message }, "Booking handler failed — falling through to AI");
          }
        }
      }

      // ===== STEP 4.7: Static Response Check =====
      t = Date.now();
      const staticResponse = await deps.staticResponder.tryRespond(
        intentResult,
        text,
        effectiveLang || null,
      );
      timings.push({ step: "static-check", durationMs: Date.now() - t });

      if (staticResponse) {
        log.info({ chatId, intent: detectedIntent, source: staticResponse.source }, "Static response");

        // Deliver static response with intent-aware delay
        const responseType = staticResponse.source === 'greeting' ? 'greeting' as const : 'static' as const;
        await deliverAndStoreWithIntentDelay(
          chatId, chat, staticResponse.content, deps, log, responseType,
        );
        await logAiSkip(chatId, detectedIntent, AI_SKIP_REASONS.STATIC, pipelineStart, timings);

        deps.cooldowns.set(chatId, Date.now());
        cleanupCooldowns(deps.cooldowns);

        deps.sseManager.broadcast("message:new", {
          chatId, senderType: "AI", content: staticResponse.content,
          confidence: 1.0, intent: detectedIntent,
        });

        log.info({ chatId, totalMs: Date.now() - pipelineStart, intent: detectedIntent }, "Pipeline complete (static)");
        return;
      }

      // ===== STEP 4.8: Cache Check =====
      t = Date.now();
      const cachedResponse = await deps.responseCache.get(
        detectedIntent as IntentClass,
        intentResult.keywords,
        effectiveLang || null,
      );
      timings.push({ step: "cache-check", durationMs: Date.now() - t });

      if (cachedResponse) {
        log.info({ chatId, intent: detectedIntent }, "Cache hit");

        await deliverAndStoreWithIntentDelay(chatId, chat, cachedResponse, deps, log, 'cache');
        await logAiSkip(chatId, detectedIntent, AI_SKIP_REASONS.CACHE_HIT, pipelineStart, timings);

        deps.cooldowns.set(chatId, Date.now());
        cleanupCooldowns(deps.cooldowns);

        deps.sseManager.broadcast("message:new", {
          chatId, senderType: "AI", content: cachedResponse,
          confidence: 1.0, intent: detectedIntent,
        });

        log.info({ chatId, totalMs: Date.now() - pipelineStart, intent: detectedIntent }, "Pipeline complete (cache)");
        return;
      }

      // ===== STEP 4.9: Budget gate (after static/cache fallbacks) =====
      if (budgetExhausted) {
        log.info({ chatId }, "Pipeline halted: budget exceeded and no static/cache match");
        const fallback = await prisma.fallbackTemplate.findUnique({ where: { scenario: 'budget_exceeded' } });
        if (fallback?.enabled) {
          await deliverAndStore(chatId, chat, fallback.message, deps, settings, log);
        }
        await logAiSkip(chatId, detectedIntent, AI_SKIP_REASONS.QUOTA_EXHAUSTED, pipelineStart, timings);
        return;
      }

      // ===== STEP 5: Build Conversation Context =====
      t = Date.now();

      // Dynamic context window — escalations/support get more history
      const needsExpanded = deps.intentClassifier.needsExpandedContext(detectedIntent as IntentClass);
      const contextLimit = needsExpanded
        ? Math.min(settings.maxContextMessages || ESCALATION_CONTEXT_MESSAGES, ESCALATION_CONTEXT_MESSAGES)
        : Math.min(settings.maxContextMessages || MAX_CONTEXT_MESSAGES, MAX_CONTEXT_MESSAGES);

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
        take: contextLimit,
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
          { chatId, intent: detectedIntent },
          "AI generation failed — sending intent-aware fallback",
        );

        // Intent-aware fallback — more helpful than generic outage message
        const intentFallback = getIntentAwareFallback(detectedIntent);
        if (intentFallback) {
          aiResponse.content = intentFallback;
        } else {
          const fallback = await prisma.fallbackTemplate.findUnique({
            where: { scenario: "outage" },
          });
          if (fallback?.enabled) {
            aiResponse.content = fallback.message;
          }
        }
        deps.sseManager.broadcast("ai:error", {
          chatId,
          reason: "AI generation failed — will retry on next message",
        });
      }

      // ===== STEP 8: Escalation Check (intent already classified pre-generation) =====
      t = Date.now();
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

      // ===== STEP 9: Low-Confidence Handoff =====
      const confidenceThreshold = settings.aiConfidenceThreshold || 0.55;
      if (
        aiResponse.confidence < confidenceThreshold &&
        aiResponse.finishReason !== "ERROR"
      ) {
        log.info(
          { chatId, confidence: aiResponse.confidence, intent: detectedIntent },
          "Low confidence — sending safe fallback and escalating",
        );

        // Send safe acknowledgment instead of silent handoff
        const lowConfFallback = await prisma.fallbackTemplate.findUnique({
          where: { scenario: 'low_confidence' },
        });
        const safeMessage = lowConfFallback?.enabled
          ? lowConfFallback.message
          : "Let me connect you with our team for better assistance.";

        await deliverAndStore(chatId, chat, safeMessage, deps, settings, log);

        // Log the skip
        await logAiSkip(chatId, detectedIntent, AI_SKIP_REASONS.LOW_CONFIDENCE, pipelineStart, timings);

        // Trigger escalation
        deps.sseManager.broadcast("chat:escalation", {
          chatId, intent: detectedIntent, userMessage: text,
          reason: "low_confidence",
        });

        timings.push({ step: "low-confidence-handoff", durationMs: Date.now() - t });
        return;
      }
      timings.push({ step: "confidence-check", durationMs: Date.now() - t });

      // ===== STEP 10: Sanitize Response =====
      t = Date.now();
      const sanitized = deps.sanitizer.sanitize(aiResponse.content);
      timings.push({ step: "sanitize", durationMs: Date.now() - t });

      if (!sanitized) {
        log.warn({ chatId }, "Sanitized response is empty — skipping");
        return;
      }

      // ===== STEP 10.5: Cache Store (for cacheable intents) =====
      deps.responseCache.set(
        detectedIntent as IntentClass,
        intentResult.keywords,
        effectiveLang || null,
        sanitized,
      ).catch(() => { /* non-critical */ });

      // ===== STEP 11: Deliver (typing delay + send) =====
      t = Date.now();
      await sendWhatsAppMessage(chatId, chat, sanitized, deps, settings, log);
      timings.push({ step: "deliver", durationMs: Date.now() - t });

      // ===== STEP 12: Store + Log =====
      t = Date.now();
      const contextMsgCount = contextMessages.length;
      const hasSummary = !!chat.conversationSummary;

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

      // AI log with enhanced tracking fields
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
          cacheHit: false,
          staticResponse: false,
          contextMessages: contextMsgCount,
          summaryUsed: hasSummary,
          pipelineTimings: timings as any,
        },
      });

      // Update daily token usage
      const today = utcMidnight();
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

      // ===== STEP 13: Smart Summarization (async, non-blocking) =====
      const totalMessages = recentMessages.length + 1;
      const tokenEstimate = contextMessages.reduce((sum, m) => sum + Math.ceil(m.content.length / 4), 0);
      const timeSinceLastSummary = chat.lastSummarizedAt
        ? Date.now() - new Date(chat.lastSummarizedAt).getTime()
        : Infinity;
      const longInactivity = timeSinceLastSummary > 4 * 60 * 60 * 1000; // 4 hours

      const shouldSummarize =
        (totalMessages >= MIN_MESSAGES_FOR_SUMMARY && !chat.conversationSummary) ||
        (tokenEstimate > SUMMARY_TOKEN_THRESHOLD && totalMessages > chat.summaryMessageCount + 10) ||
        (longInactivity && totalMessages > chat.summaryMessageCount + 5);

      if (shouldSummarize) {
        triggerSummarization(
          chatId,
          deps.aiService,
          settings.aiModel || "gemini-2.5-flash",
          totalMessages,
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
          contextSize: contextMsgCount,
          summaryUsed: hasSummary,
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
    const { hour, minute } = getTimePartsInTz(new Date(), timezone);
    const currentTime = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;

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
 * Send a message via WhatsApp with typing delay (no DB storage).
 * Used by all paths; DB storage is handled separately per path.
 */
async function sendWhatsAppMessage(
  chatId: string,
  chat: { remoteJid: string | null; phoneNumber: string },
  content: string,
  deps: PipelineDeps,
  settings: { typingDelayMin: number; typingDelayMax: number; typingDelayVariance: number },
  log: any,
): Promise<void> {
  const waClient = deps.getWhatsAppClient();
  const sock = waClient.getSocket();
  if (sock && waClient.isReady()) {
    const jid = chat.remoteJid || `${chat.phoneNumber}@s.whatsapp.net`;

    const delayMs = calculateTypingDelay(content, {
      minMs: settings.typingDelayMin || 1000,
      maxMs: settings.typingDelayMax || 3000,
      varianceMs: settings.typingDelayVariance || 300,
    });

    await sock.sendPresenceUpdate("composing", jid);
    await sleep(delayMs);
    await sock.sendPresenceUpdate("available", jid);

    await sock.sendMessage(jid, { text: content });
    log.info(
      { chatId, delayMs, responseLength: content.length },
      "Message sent",
    );
  }
}

/**
 * Send a message with intent-aware typing delay.
 * Used by static, cache, and other non-AI paths for natural-feeling speed.
 */
async function sendWhatsAppMessageWithIntentDelay(
  chatId: string,
  chat: { remoteJid: string | null; phoneNumber: string },
  content: string,
  deps: PipelineDeps,
  log: any,
  responseType: 'greeting' | 'static' | 'cache' | 'booking' | 'ai' | 'fallback',
): Promise<void> {
  const waClient = deps.getWhatsAppClient();
  const sock = waClient.getSocket();
  if (sock && waClient.isReady()) {
    const jid = chat.remoteJid || `${chat.phoneNumber}@s.whatsapp.net`;
    const delayMs = calculateIntentDelay(content, responseType);

    await sock.sendPresenceUpdate("composing", jid);
    await sleep(delayMs);
    await sock.sendPresenceUpdate("available", jid);

    await sock.sendMessage(jid, { text: content });
    log.info(
      { chatId, delayMs, responseType, responseLength: content.length },
      "Message sent (intent delay)",
    );
  }
}

/**
 * Deliver a response + store in DB.
 * Used by static/cache paths where there's no separate store step.
 */
async function deliverAndStore(
  chatId: string,
  chat: { remoteJid: string | null; phoneNumber: string },
  content: string,
  deps: PipelineDeps,
  settings: { typingDelayMin: number; typingDelayMax: number; typingDelayVariance: number },
  log: any,
): Promise<void> {
  await sendWhatsAppMessage(chatId, chat, content, deps, settings, log);

  // Store AI message
  await prisma.message.create({
    data: { chatId, senderType: SenderType.AI, content },
  });

  // Update chat
  await prisma.chat.update({
    where: { id: chatId },
    data: {
      lastMessage: content,
      lastMessageAt: new Date(),
      lastActivityAt: new Date(),
    },
  });
}

/**
 * Deliver + store with intent-aware delay.
 * Used by static/cache/greeting paths for natural-feeling response speed.
 */
async function deliverAndStoreWithIntentDelay(
  chatId: string,
  chat: { remoteJid: string | null; phoneNumber: string },
  content: string,
  deps: PipelineDeps,
  log: any,
  responseType: 'greeting' | 'static' | 'cache' | 'booking' | 'ai' | 'fallback',
): Promise<void> {
  await sendWhatsAppMessageWithIntentDelay(chatId, chat, content, deps, log, responseType);

  await prisma.message.create({
    data: { chatId, senderType: SenderType.AI, content },
  });

  await prisma.chat.update({
    where: { id: chatId },
    data: {
      lastMessage: content,
      lastMessageAt: new Date(),
      lastActivityAt: new Date(),
    },
  });
}

/**
 * Log when AI generation was skipped (static, cache, spam, low confidence, etc.)
 */
async function logAiSkip(
  chatId: string,
  intent: string,
  skipReason: string,
  pipelineStart: number,
  timings: StepTiming[],
): Promise<void> {
  await prisma.aiLog.create({
    data: {
      chatId,
      responseTime: Date.now() - pipelineStart,
      promptTokens: 0,
      completionTokens: 0,
      model: 'none',
      provider: skipReason === AI_SKIP_REASONS.STATIC ? 'static' : skipReason === AI_SKIP_REASONS.CACHE_HIT ? 'cache' : 'skipped',
      confidence: skipReason === AI_SKIP_REASONS.SPAM ? 0 : 1.0,
      intentClass: intent,
      success: true,
      staticResponse: skipReason === AI_SKIP_REASONS.STATIC,
      cacheHit: skipReason === AI_SKIP_REASONS.CACHE_HIT,
      skipReason,
      pipelineTimings: timings as any,
    },
  });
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
    "hai", "hain", "ho", "hoga", "hogi", "tha", "thi", "the",
    "kya", "kaise", "kab", "kahan", "kaun", "kitna", "kitne", "kitni",
    "mein", "mujhe", "mera", "meri", "mere",
    "aap", "aapka", "aapke", "aapki", "tum", "tumhara",
    "yeh", "woh", "ye", "wo", "isko", "usko",
    "ka", "ke", "ki", "ko", "se", "par", "pe", "ne",
    "aur", "ya", "lekin", "agar", "toh", "bhi", "sirf",
    "hum", "humara", "unka", "unke", "unki",
    "nahi", "nahin", "mat", "naa",
    "karo", "kare", "karenge", "karega", "karegi", "karna",
    "batao", "bataiye", "bataye", "bhejo", "bhejiye", "bhejdo",
    "chahiye", "chahte", "chahti", "chahunga",
    "accha", "achha", "theek", "thik", "sahi",
    "namaste", "namaskar", "dhanyavaad", "shukriya",
    "ji", "jee", "haan", "zaroor", "bilkul",
    "paisa", "rupee", "rupaye", "samay", "din", "raat", "subah", "shaam",
    "yoga", "pranayam", "dhyan", "asan", "asana",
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
 * Trigger structured conversation summarization in the background.
 * Uses structured fact preservation instead of freeform summaries.
 */
async function triggerSummarization(
  chatId: string,
  aiService: AIService,
  model: string,
  messageCount: number,
): Promise<void> {
  const messages = await prisma.message.findMany({
    where: { chatId, senderType: { not: SenderType.SYSTEM } },
    orderBy: { createdAt: "asc" },
    take: 40,
    select: { senderType: true, content: true },
  });

  if (messages.length < 10) return;

  const transcript = messages
    .map(
      (m) =>
        `${m.senderType === SenderType.USER ? "Customer" : "Assistant"}: ${m.content}`,
    )
    .join("\n");

  const response = await aiService.generate({
    messages: [{ role: "user", content: transcript }],
    systemPrompt: [
      'Summarize this conversation as structured facts. Output ONLY:',
      '- Issue: [main customer issue/question]',
      '- Status: [resolved/pending/escalated]',
      '- Details: [key booking/pricing/service details discussed]',
      '- Preferences: [any stated customer preferences]',
      '- Action: [any pending actions or follow-ups]',
      'Be concise. Skip empty fields.',
    ].join('\n'),
    model,
    timeoutMs: 15000,
    maxOutputLength: 250,
  });

  if (response.finishReason !== "ERROR" && response.content) {
    await prisma.chat.update({
      where: { id: chatId },
      data: {
        conversationSummary: response.content.trim(),
        lastSummarizedAt: new Date(),
        summaryMessageCount: messageCount,
      },
    });
  }
}

/**
 * Return a helpful, intent-specific fallback message when AI generation fails.
 * This is much better UX than a generic "technical issue" message.
 */
function getIntentAwareFallback(intent: string): string | null {
  switch (intent) {
    case 'faq':
    case 'general':
      return '🙏 Welcome to Spanda Wellness!\n\nHere\'s how I can help:\n\n1️⃣ *Book an Appointment* — Just say "book appointment"\n2️⃣ *Class Info* — Ask about yoga, meditation, or wellness classes\n3️⃣ *Pricing* — Ask "what are the prices?"\n4️⃣ *Location & Hours* — Ask "where are you located?"\n5️⃣ *Talk to Us* — Say "connect me to someone"\n\nPlease feel free to ask anything! 😊';

    case 'pricing':
      return '💰 For detailed pricing information, please contact us directly or say *"connect me to someone"* and our team will help you with the latest plans and offers.';

    case 'booking':
      return '📅 I\'d love to help you book an appointment! Just say *"book appointment"* and I\'ll guide you through the process step by step.';

    case 'human_support':
    case 'escalation':
      return '🙏 I understand you\'d like to speak with our team. Please hold on — our team will get back to you shortly. You can also reach us directly during business hours.';

    case 'complaint':
      return '🙏 We\'re sorry to hear you\'re facing an issue. Your concern is important to us. Our team has been notified and will reach out to you as soon as possible.';

    case 'refund':
      return '🙏 We understand your concern about a refund. Our team will review your request and get back to you shortly. Thank you for your patience.';

    default:
      return null;
  }
}
