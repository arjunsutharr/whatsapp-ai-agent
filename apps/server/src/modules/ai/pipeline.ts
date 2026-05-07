import { prisma, ChatStatus, SenderType } from '@repo/database';
import { AIService, PromptComposer, ResponseSanitizer } from '@repo/ai';
import type { PipelineContext, PipelineResult, StepTiming, ConversationMessage } from '@repo/shared';
import { ESCALATION_INTENTS } from '@repo/shared';
import { createCorrelationLogger } from '../../infra/logger.js';
import { ChatMutex } from '../../infra/mutex.js';
import { calculateTypingDelay, sleep } from '../../infra/delay.js';
import type { WhatsAppClient } from '../whatsapp/client.js';
import type { SSEManager } from '../api/sse/event-emitter.js';
import { KnowledgeRetriever } from '../knowledge/retriever.js';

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

/**
 * Sequential AI pipeline that processes incoming messages through
 * a series of checks and transformations.
 *
 * Flow: Gate Check → Build Context → Generate → Sanitize → Deliver
 *
 * Designed as simple sequential steps — not over-engineered.
 * Each step can halt the pipeline early with a reason.
 */
export function createPipeline(deps: PipelineDeps) {
  return async function processPipeline(
    chatId: string,
    text: string,
    correlationId: string,
  ): Promise<void> {
    const { logger: log } = createCorrelationLogger('pipeline', correlationId);
    const timings: StepTiming[] = [];
    const pipelineStart = Date.now();

    // ===== STEP 1: Acquire Mutex =====
    let t = Date.now();
    const acquired = await deps.mutex.acquireWithWait(chatId, 30000);
    timings.push({ step: 'mutex', durationMs: Date.now() - t });

    if (!acquired) {
      log.warn({ chatId }, 'Could not acquire mutex — skipping');
      return;
    }

    try {
      // ===== STEP 2: Gate Checks =====
      t = Date.now();
      const gateResult = await gateCheck(chatId, deps.cooldowns);
      timings.push({ step: 'gate-check', durationMs: Date.now() - t });

      if (gateResult.halt) {
        log.info({ chatId, reason: gateResult.reason }, 'Pipeline halted at gate check');
        return;
      }

      // ===== STEP 3: Build Conversation Context =====
      t = Date.now();
      const chat = await prisma.chat.findUnique({ where: { id: chatId } });
      const { messages: contextMessages, systemPrompt: basePrompt } = await buildContext(chatId, deps.promptComposer);
      timings.push({ step: 'build-context', durationMs: Date.now() - t });

      // Add the new user message to context
      contextMessages.push({ role: 'user', content: text });

      // ===== STEP 3.5: Knowledge Retrieval (lightweight RAG) =====
      t = Date.now();
      const knowledge = await deps.knowledgeRetriever.retrieve(text, chat?.language || undefined);
      timings.push({ step: 'knowledge-retrieval', durationMs: Date.now() - t });

      // Augment system prompt with retrieved knowledge
      let systemPrompt = basePrompt;
      if (knowledge.context) {
        systemPrompt += `\n\n## Verified Business Information\n${knowledge.context}`;
        systemPrompt += `\n\n## IMPORTANT\n${deps.promptComposer.buildGroundingRule()}`;
        log.debug({ chatId, knowledgeCount: knowledge.entries.length }, 'Knowledge injected');
      }

      // ===== STEP 4: Generate AI Response =====
      t = Date.now();
      const settings = await prisma.settings.findUnique({ where: { id: 'default' } });

      const aiResponse = await deps.aiService.generate({
        messages: contextMessages,
        systemPrompt,
        model: settings?.aiModel || 'gemini-2.5-flash',
        timeoutMs: settings?.aiTimeoutMs || 30000,
        maxOutputLength: settings?.aiResponseMaxLength || 500,
      });
      timings.push({ step: 'generate', durationMs: Date.now() - t });

      // Check if AI generation failed (fallback response)
      if (aiResponse.finishReason === 'ERROR') {
        log.warn({ chatId }, 'AI generation failed — sending fallback, keeping AI active');

        // Send fallback but DON'T switch to HUMAN_ACTIVE on a single failure
        const fallback = await prisma.fallbackTemplate.findUnique({ where: { scenario: 'outage' } });
        if (fallback?.enabled) {
          aiResponse.content = fallback.message;
        }
        // Just broadcast the issue — don't lock the chat
        deps.sseManager.broadcast('ai:error', { chatId, reason: 'AI generation failed — will retry on next message' });
      }

      // ===== STEP 5: Confidence Check =====
      t = Date.now();
      const confidenceThreshold = settings?.aiConfidenceThreshold || 0.7;
      if (aiResponse.confidence < confidenceThreshold && aiResponse.finishReason !== 'ERROR') {
        log.info({ chatId, confidence: aiResponse.confidence }, 'Low confidence — sending response anyway');
        // Still send the AI response — don't block the chat for low confidence
        // Only log it for monitoring, the response is usually still useful
      }
      timings.push({ step: 'confidence-check', durationMs: Date.now() - t });

      // ===== STEP 6: Sanitize Response =====
      t = Date.now();
      const sanitized = deps.sanitizer.sanitize(aiResponse.content);
      timings.push({ step: 'sanitize', durationMs: Date.now() - t });

      if (!sanitized) {
        log.warn({ chatId }, 'Sanitized response is empty — skipping');
        return;
      }

      // ===== STEP 7: Deliver (typing delay + send) =====
      t = Date.now();
      if (!chat) return;

      const waClient = deps.getWhatsAppClient();
      const sock = waClient.getSocket();
      if (sock && waClient.isReady()) {
        // Use the stored remoteJid, fallback to @s.whatsapp.net for legacy chats
        const jid = chat.remoteJid || `${chat.phoneNumber}@s.whatsapp.net`;

        // Calculate and apply typing delay
        const delayMs = calculateTypingDelay(sanitized, {
          minMs: settings?.typingDelayMin || 1500,
          maxMs: settings?.typingDelayMax || 5000,
          varianceMs: settings?.typingDelayVariance || 500,
        });

        // Show typing indicator
        await sock.sendPresenceUpdate('composing', jid);
        await sleep(delayMs);
        await sock.sendPresenceUpdate('available', jid);

        // Send message
        await sock.sendMessage(jid, { text: sanitized });
        log.info({ chatId, delayMs, responseLength: sanitized.length }, 'Message sent');
      }
      timings.push({ step: 'deliver', durationMs: Date.now() - t });

      // ===== STEP 8: Store + Log =====
      t = Date.now();

      // Store AI message
      await prisma.message.create({
        data: {
          chatId,
          senderType: SenderType.AI,
          content: sanitized,
          tokensUsed: aiResponse.promptTokens + aiResponse.completionTokens,
          confidence: aiResponse.confidence,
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
          success: aiResponse.finishReason !== 'ERROR',
          pipelineTimings: timings as any,
        },
      });

      // Update daily token usage
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      await prisma.tokenUsage.upsert({
        where: { date: today },
        update: {
          totalTokens: { increment: aiResponse.promptTokens + aiResponse.completionTokens },
          requestCount: { increment: 1 },
        },
        create: {
          date: today,
          totalTokens: aiResponse.promptTokens + aiResponse.completionTokens,
          requestCount: 1,
        },
      });

      // Set cooldown
      deps.cooldowns.set(chatId, Date.now());

      timings.push({ step: 'store-log', durationMs: Date.now() - t });

      // Emit SSE
      deps.sseManager.broadcast('message:new', {
        chatId,
        senderType: 'AI',
        content: sanitized,
        confidence: aiResponse.confidence,
      });

      log.info({
        chatId,
        totalMs: Date.now() - pipelineStart,
        steps: timings,
      }, 'Pipeline complete');

    } finally {
      await deps.mutex.release(chatId);
    }
  };
}

// ===== Helper Functions =====

async function gateCheck(
  chatId: string,
  cooldowns: Map<string, number>,
): Promise<{ halt: boolean; reason?: string }> {
  const settings = await prisma.settings.findUnique({ where: { id: 'default' } });
  if (!settings) return { halt: true, reason: 'No settings found' };

  // Emergency pause
  if (settings.emergencyPauseAll) {
    return { halt: true, reason: 'emergency_pause' };
  }

  // Global AI disabled
  if (!settings.aiGloballyEnabled) {
    return { halt: true, reason: 'ai_globally_disabled' };
  }

  // Chat-level checks
  const chat = await prisma.chat.findUnique({ where: { id: chatId } });
  if (!chat) return { halt: true, reason: 'chat_not_found' };

  // Chat status
  if (chat.status !== ChatStatus.AI_ACTIVE) {
    return { halt: true, reason: `chat_status_${chat.status}` };
  }

  // AI paused until
  if (chat.aiPausedUntil && new Date() < chat.aiPausedUntil) {
    return { halt: true, reason: 'ai_paused_temporarily' };
  }

  // Human cooldown
  if (chat.humanCooldownUntil && new Date() < chat.humanCooldownUntil) {
    return { halt: true, reason: 'human_cooldown' };
  }

  // Quiet hours (timezone-aware)
  if (settings.quietHoursEnabled && settings.quietHoursStart && settings.quietHoursEnd) {
    const isQuiet = isInQuietHours(
      settings.quietHoursStart,
      settings.quietHoursEnd,
      settings.quietHoursTimezone,
    );
    if (isQuiet) {
      return { halt: true, reason: 'quiet_hours' };
    }
  }

  // Cooldown between AI replies
  const lastReply = cooldowns.get(chatId);
  if (lastReply && Date.now() - lastReply < settings.cooldownMs) {
    return { halt: true, reason: 'cooldown' };
  }

  // Budget check
  if (settings.dailyTokenBudget > 0) {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const usage = await prisma.tokenUsage.findUnique({ where: { date: today } });
    if (usage && usage.totalTokens >= settings.dailyTokenBudget) {
      return { halt: true, reason: 'budget_exceeded' };
    }
  }

  return { halt: false };
}

async function buildContext(
  chatId: string,
  promptComposer: PromptComposer,
): Promise<{ messages: ConversationMessage[]; systemPrompt: string }> {
  const settings = await prisma.settings.findUnique({ where: { id: 'default' } });
  const profile = await prisma.businessProfile.findUnique({ where: { id: 'default' } });
  const chat = await prisma.chat.findUnique({ where: { id: chatId } });

  // Fetch recent messages for context
  const recentMessages = await prisma.message.findMany({
    where: { chatId },
    orderBy: { createdAt: 'desc' },
    take: settings?.maxContextMessages || 20,
  });

  // Build conversation messages for AI
  const messages: ConversationMessage[] = recentMessages.reverse().map((m) => ({
    role: m.senderType === 'USER' ? 'user' as const : 'assistant' as const,
    content: m.content,
    timestamp: m.createdAt,
  }));

  // Prepend conversation summary if available
  if (chat?.conversationSummary) {
    messages.unshift({
      role: 'user',
      content: `[Previous conversation summary: ${chat.conversationSummary}]`,
    });
  }

  // Build structured system prompt
  const systemPrompt = promptComposer.compose({
    coreRules: settings?.systemPrompt || 'You are a helpful business assistant.',
    businessContext: profile ? promptComposer.buildBusinessContext(profile) : '',
    safetyRules: promptComposer.buildSafetyRules(),
    languageRule: chat?.language ? promptComposer.buildLanguageRule(chat.language) : undefined,
    memorySummary: chat?.conversationSummary || undefined,
  });

  return { messages, systemPrompt };
}

function isInQuietHours(start: string, end: string, timezone: string): boolean {
  try {
    const now = new Date();
    const formatter = new Intl.DateTimeFormat('en-US', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
      timeZone: timezone,
    });
    const currentTime = formatter.format(now);

    // Simple string comparison works for HH:MM format
    if (start <= end) {
      // Same day range (e.g., 09:00 - 18:00)
      return currentTime >= start && currentTime < end;
    } else {
      // Overnight range (e.g., 22:00 - 08:00)
      return currentTime >= start || currentTime < end;
    }
  } catch {
    return false;
  }
}
