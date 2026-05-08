import { Router, type Request, type Response } from 'express';
import { prisma, ChatStatus, SenderType } from '@repo/database';
import { updateChatSchema, sendMessageSchema, chatListQuerySchema } from '@repo/shared';
import { authMiddleware } from '../middleware/auth.js';
import { validate, asyncHandler } from '../middleware/validate.js';

const router = Router();
router.use(authMiddleware);

function paramId(req: Request): string {
  const id = req.params.id;
  return Array.isArray(id) ? id[0] : id;
}

// List chats with search, filter, pagination
router.get('/', validate(chatListQuerySchema, 'query'), asyncHandler(async (req: Request, res: Response) => {
  const { page, pageSize, search, status, hasUnread } = (req as any).validatedQuery;

  const where: any = {};
  if (status) where.status = status;
  if (hasUnread) where.unreadCount = { gt: 0 };
  if (search) {
    where.OR = [
      { phoneNumber: { contains: search } },
      { customerName: { contains: search, mode: 'insensitive' } },
      { tags: { has: search } },
    ];
  }

  // Filter by connected bot number — only show chats for the current device
  const { getWhatsAppClient } = await import('../../../infra/service-registry.js');
  const waClient = getWhatsAppClient();
  const botAccount = waClient?.getAccountInfo();
  if (botAccount?.phoneNumber) {
    where.botNumber = botAccount.phoneNumber;
  }

  const [chats, total] = await Promise.all([
    prisma.chat.findMany({
      where,
      orderBy: { lastMessageAt: 'desc' },
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
    prisma.chat.count({ where }),
  ]);

  res.json({
    success: true,
    data: chats,
    total,
    page,
    pageSize,
    totalPages: Math.ceil(total / pageSize),
  });
}));

// Get single chat with recent messages
router.get('/:id', asyncHandler(async (req: Request, res: Response) => {
  const id = paramId(req);
  const chat = await prisma.chat.findUnique({
    where: { id },
    include: {
      messages: {
        orderBy: { createdAt: 'desc' },
        take: 50,
      },
    },
  });

  if (!chat) {
    res.status(404).json({ success: false, error: 'Chat not found' });
    return;
  }

  // Mark as read
  if (chat.unreadCount > 0) {
    await prisma.chat.update({
      where: { id: chat.id },
      data: { unreadCount: 0 },
    });
  }

  // Reverse messages to show oldest first
  (chat as any).messages.reverse();

  res.json({ success: true, data: chat });
}));

// Update chat (status, notes, tags, etc.)
router.patch('/:id', validate(updateChatSchema), asyncHandler(async (req: Request, res: Response) => {
  const id = paramId(req);
  const data = (req as any).validatedBody;

  const chat = await prisma.chat.findUnique({ where: { id } });
  if (!chat) {
    res.status(404).json({ success: false, error: 'Chat not found' });
    return;
  }

  // Handle status changes with cooldown
  const updateData: any = { ...data };
  if (data.status) {
    if (chat.status === ChatStatus.HUMAN_ACTIVE && data.status === 'AI_ACTIVE') {
      const settings = await prisma.settings.findUnique({ where: { id: 'default' } });
      updateData.humanCooldownUntil = new Date(Date.now() + (settings?.humanCooldownMs || 300000));
    }
    if (data.status === 'AI_ACTIVE') {
      updateData.aiDisabledReason = null;
      updateData.aiPausedUntil = null;
    }
    if (data.status === 'HUMAN_ACTIVE') {
      updateData.aiDisabledReason = 'handoff';
    } else if (data.status === 'PAUSED') {
      updateData.aiDisabledReason = 'manual';
    }
  }

  const updated = await prisma.chat.update({ where: { id }, data: updateData });

  await prisma.auditLog.create({
    data: {
      chatId: chat.id,
      action: data.status ? 'CHAT_STATUS_CHANGED' : 'SETTINGS_UPDATED',
      details: { previous: { status: chat.status }, new: data },
      performedBy: 'admin',
    },
  });

  res.json({ success: true, data: updated });
}));

// Get paginated messages for a chat
router.get('/:id/messages', asyncHandler(async (req: Request, res: Response) => {
  const id = paramId(req);
  const page = parseInt(req.query.page as string) || 1;
  const pageSize = parseInt(req.query.pageSize as string) || 50;

  const [messages, total] = await Promise.all([
    prisma.message.findMany({
      where: { chatId: id },
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
    prisma.message.count({ where: { chatId: id } }),
  ]);

  res.json({
    success: true,
    data: messages.reverse(),
    total,
    page,
    pageSize,
    totalPages: Math.ceil(total / pageSize),
  });
}));

// Send manual reply (stores in DB — WhatsApp send is via /api/chats/:id/send in index.ts)
router.post('/:id/messages', validate(sendMessageSchema), asyncHandler(async (req: Request, res: Response) => {
  const id = paramId(req);
  const { content } = (req as any).validatedBody;

  const chat = await prisma.chat.findUnique({ where: { id } });
  if (!chat) {
    res.status(404).json({ success: false, error: 'Chat not found' });
    return;
  }

  const message = await prisma.message.create({
    data: { chatId: chat.id, senderType: SenderType.HUMAN, content },
  });

  await prisma.chat.update({
    where: { id: chat.id },
    data: { lastMessage: content, lastMessageAt: new Date(), lastActivityAt: new Date() },
  });

  await prisma.auditLog.create({
    data: {
      chatId: chat.id,
      action: 'MANUAL_REPLY',
      details: { contentLength: content.length },
      performedBy: 'admin',
    },
  });

  res.json({ success: true, data: message });
}));

// Clear conversation context — resets AI memory for this chat
router.delete('/:id/context', asyncHandler(async (req: Request, res: Response) => {
  const id = paramId(req);

  // Clear summary and conversation mode
  await prisma.chat.update({ where: { id }, data: { conversationSummary: null, conversationMode: null } });

  // Insert a context-reset marker — pipeline will only load messages after this
  await prisma.message.create({
    data: {
      chatId: id,
      senderType: SenderType.SYSTEM,
      content: '--- CONTEXT CLEARED ---',
    },
  });

  await prisma.auditLog.create({
    data: { chatId: id, action: 'CONTEXT_CLEARED', performedBy: 'admin' },
  });

  // Clear any active booking flow state in Redis
  try {
    const { getRedis } = await import('../../../infra/service-registry.js');
    const redis = getRedis();
    if (redis) {
      await redis.del(`booking:conv:${id}`);
    }
  } catch { /* non-critical */ }

  res.json({ success: true, message: 'Context cleared' });
}));

export default router;
