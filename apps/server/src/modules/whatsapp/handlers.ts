import type { proto } from '@whiskeysockets/baileys';
import type Redis from 'ioredis';
import { prisma, SenderType, ChatStatus } from '@repo/database';
import { createCorrelationLogger } from '../../infra/logger.js';
import { validateMessage, type ValidatedMessage } from './message-validator.js';
import { MessageDeduplicator } from './deduplicator.js';
import { MessageBatcher } from './message-batcher.js';
import { WhatsAppClient } from './client.js';
import type { SSEManager } from '../api/sse/event-emitter.js';
import type { IdentityService } from '../identity/identity-service.js';

const ATTACHMENT_PLACEHOLDER: Record<string, string> = {
  IMAGE: '[Customer sent an image]',
  VIDEO: '[Customer sent a video]',
  AUDIO: '[Customer sent a voice note]',
  DOCUMENT: '[Customer sent a document]',
  LOCATION: '[Customer shared a location]',
  CONTACT: '[Customer shared a contact]',
};

interface HandlerDependencies {
  getWhatsAppClient: () => WhatsAppClient;
  deduplicator: MessageDeduplicator;
  batcher: MessageBatcher;
  sseManager: SSEManager;
  redis: Redis;
  identityService: IdentityService;
  processPipeline: (chatId: string, text: string, correlationId: string) => Promise<void>;
}

/**
 * Handles incoming WhatsApp messages.
 * Validates, deduplicates, batches, and routes to the AI pipeline.
 */
export function createMessageHandler(deps: HandlerDependencies) {
  return async function handleMessage(rawMsg: unknown): Promise<void> {
    const msg = rawMsg as proto.IWebMessageInfo;
    const { logger: log, correlationId } = createCorrelationLogger('whatsapp:handler');

    // 1. Validate message type (LID messages are filtered out by validator)
    const validated = validateMessage(msg);
    if (!validated) return;

    // 2. Check if warming up
    if (deps.getWhatsAppClient().isWarmingUp()) {
      log.debug({ phoneNumber: validated.phoneNumber }, 'Skipping — warmup period');
      return;
    }

    // 3. Deduplicate
    const isNew = await deps.deduplicator.isNew(validated.messageId);
    if (!isNew) return;

    log.info({
      phoneNumber: validated.phoneNumber,
      fromMe: validated.fromMe,
      messageType: validated.messageType,
      hasAttachment: validated.hasAttachment,
    }, 'Processing message');

    // 3.5. Customer rate limiting (skip for outgoing messages)
    if (!validated.fromMe) {
      const rateLimited = await checkCustomerRateLimit(deps.redis, validated.phoneNumber);
      if (rateLimited) {
        log.warn({ phoneNumber: validated.phoneNumber }, 'Customer rate limited — skipping');
        return;
      }
    }

    // 4. Handle outgoing human messages (auto-detect human takeover)
    if (validated.fromMe) {
      await handleOutgoingHumanMessage(validated, deps, correlationId, log);
      return;
    }

    // 5. Upsert chat and store incoming message
    const botAccount = deps.getWhatsAppClient().getAccountInfo();
    const chat = await upsertChat(validated, botAccount?.phoneNumber);
    await storeMessage(chat.id, validated, SenderType.USER);

    // 5.5. Upsert Contact identity (centralized identity resolution)
    if (!validated.fromMe) {
      try {
        const contact = await deps.identityService.upsertFromMessage({
          remoteJid: validated.remoteJid,
          pushName: validated.pushName,
          remoteJidAlt: validated.remoteJidAlt,
        });

        // Link Chat to Contact if not already linked
        if (!chat.contactId || chat.contactId !== contact.id) {
          await deps.identityService.linkChatToContact(chat.id, contact.id);
        }

        // Try in-memory LID map as additional resolution source
        if (contact.phoneConfidence === 'UNRESOLVED' && validated.remoteJid.endsWith('@lid')) {
          const resolvedPhone = deps.getWhatsAppClient().getPhoneForLid(validated.remoteJid);
          if (resolvedPhone) {
            await deps.identityService.updatePhoneNumber(
              contact.id, resolvedPhone, 'INFERRED', 'signal_repo',
            );
          }
        }

        log.info(
          { chatId: chat.id, contactId: contact.id, identity: contact.whatsappIdentity, type: contact.identityType, hasPhone: !!contact.phoneNumber },
          'Contact identity resolved',
        );
      } catch (err) {
        log.warn({ error: err instanceof Error ? err.message : String(err) }, 'Contact upsert failed (non-critical)');
      }
    }

    // 6. Emit SSE event for dashboard
    deps.sseManager.broadcast('message:new', {
      chatId: chat.id,
      phoneNumber: validated.phoneNumber,
      senderType: 'USER',
      content: validated.text || ATTACHMENT_PLACEHOLDER[validated.messageType] || '[Message]',
      messageType: validated.messageType,
      hasAttachment: validated.hasAttachment,
    });

    // 7. Prepare text for AI (append attachment placeholder if needed)
    let textForAI = validated.text;
    if (validated.hasAttachment && !textForAI) {
      textForAI = ATTACHMENT_PLACEHOLDER[validated.messageType] || '[Attachment received]';
    } else if (validated.hasAttachment && textForAI) {
      textForAI = `${ATTACHMENT_PLACEHOLDER[validated.messageType]}\n${textForAI}`;
    }

    if (!textForAI) {
      log.debug('No text content to process');
      return;
    }

    // 8. Batch messages (wait for rapid-message window)
    const combinedText = await deps.batcher.addMessage(chat.id, textForAI);

    // Skip if this was a duplicate batched message (only first resolver gets text)
    if (!combinedText) return;

    // 9. Route to AI pipeline
    await deps.processPipeline(chat.id, combinedText, correlationId);
  };
}

/**
 * Try to resolve a real phone number from a WhatsApp LID JID.
 * Uses Baileys' internal signalRepository LID mapping.
 */
async function resolvePhoneFromLid(
  lidJid: string,
  waClient: WhatsAppClient,
  log: any,
): Promise<string | null> {
  const sock = waClient.getSocket();
  if (!sock) return null;

  // Try signalRepository.lidMapping (Baileys internal mapping)
  try {
    const repo = (sock as any).signalRepository;
    if (repo?.lidMapping?.getPNForLID) {
      const pnJid = await repo.lidMapping.getPNForLID(lidJid);
      if (pnJid) {
        const phone = pnJid.split('@')[0];
        if (phone && phone.length <= 15) return phone;
      }
    }
  } catch { /* not available in this version */ }

  // Fallback: check store contacts
  try {
    const store = (sock as any).store;
    if (store?.contacts) {
      const lid = lidJid.split('@')[0];
      for (const [jid, contact] of Object.entries(store.contacts)) {
        const c = contact as any;
        if (c.lid === lid || c.lidJid === lidJid) {
          const phone = jid.split('@')[0];
          if (phone && phone.length <= 15 && /^\d+$/.test(phone)) return phone;
        }
      }
    }
  } catch { /* store not available */ }

  return null;
}

/**
 * Handle outgoing human messages — auto-pause AI when human intervenes.
 */
async function handleOutgoingHumanMessage(
  msg: ValidatedMessage,
  deps: HandlerDependencies,
  correlationId: string,
  log: ReturnType<typeof createCorrelationLogger>['logger'],
): Promise<void> {
  const chat = await prisma.chat.findUnique({
    where: { phoneNumber: msg.phoneNumber },
  });

  if (!chat) return;

  // Only auto-pause if AI is currently active
  if (chat.status === ChatStatus.AI_ACTIVE) {
    log.info({ chatId: chat.id }, 'Human outgoing message detected — pausing AI');

    await prisma.chat.update({
      where: { id: chat.id },
      data: {
        status: ChatStatus.HUMAN_ACTIVE,
        aiDisabledReason: 'handoff',
        unreadCount: 0, // Human is actively reading — clear unread
      },
    });

    // Store system message
    await prisma.message.create({
      data: {
        chatId: chat.id,
        senderType: SenderType.SYSTEM,
        content: 'AI paused — human intervention detected',
      },
    });

    // Log audit
    await prisma.auditLog.create({
      data: {
        chatId: chat.id,
        action: 'TAKEOVER_ACTIVATED',
        details: { trigger: 'auto_detect', correlationId },
        performedBy: 'system',
      },
    });

    // Cancel any pending batch for this chat
    deps.batcher.cancelBatch(chat.id);

    // Notify dashboard
    deps.sseManager.broadcast('takeover:triggered', {
      chatId: chat.id,
      reason: 'Human outgoing message detected',
    });
  }

  // Store the outgoing human message
  await storeMessage(chat.id, msg, SenderType.HUMAN);
}

async function upsertChat(msg: ValidatedMessage, botNumber?: string) {
  return prisma.chat.upsert({
    where: { phoneNumber: msg.phoneNumber },
    update: {
      remoteJid: msg.remoteJid,
      lastMessage: msg.text || `[${msg.messageType}]`,
      lastMessageAt: new Date(),
      lastActivityAt: new Date(),
      unreadCount: { increment: 1 },
      ...(botNumber ? { botNumber } : {}),
      // Update customer name if we get a push name and don't have one yet
      ...(msg.pushName ? { customerName: msg.pushName } : {}),
    },
    create: {
      phoneNumber: msg.phoneNumber,
      remoteJid: msg.remoteJid,
      customerName: msg.pushName,
      lastMessage: msg.text || `[${msg.messageType}]`,
      lastMessageAt: new Date(),
      lastActivityAt: new Date(),
      unreadCount: 1,
      ...(botNumber ? { botNumber } : {}),
    },
  });
}

async function storeMessage(
  chatId: string,
  msg: ValidatedMessage,
  senderType: SenderType,
) {
  return prisma.message.create({
    data: {
      chatId,
      senderType,
      content: msg.text || `[${msg.messageType}]`,
      messageType: msg.messageType as any,
      whatsappMessageId: msg.messageId || undefined,
      hasAttachment: msg.hasAttachment,
      attachmentType: msg.attachmentType,
    },
  });
}

/**
 * Per-customer rate limiting using Redis INCR + TTL.
 * Returns true if the customer has exceeded the rate limit.
 */
async function checkCustomerRateLimit(redis: Redis, phoneNumber: string): Promise<boolean> {
  const settings = await prisma.settings.findUnique({ where: { id: 'default' } });
  const maxPerMin = settings?.customerRateLimitPerMin || 15;

  const key = `ratelimit:customer:${phoneNumber}`;
  const count = await redis.incr(key);

  // Set TTL on first increment
  if (count === 1) {
    await redis.expire(key, 60);
  }

  return count > maxPerMin;
}
