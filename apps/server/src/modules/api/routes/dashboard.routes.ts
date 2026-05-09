import { Router, type Request, type Response } from 'express';
import { prisma, ChatStatus } from '@repo/database';
import { authMiddleware } from '../middleware/auth.js';
import { asyncHandler } from '../middleware/validate.js';
import { utcMidnight } from '../../../infra/date-utils.js';

const router = Router();
router.use(authMiddleware);

// Dashboard statistics
router.get('/stats', asyncHandler(async (_req: Request, res: Response) => {
  const now = new Date();
  const today = utcMidnight();
  const yesterday = new Date(today.getTime() - 24 * 60 * 60 * 1000);

  const botFilter: any = {};
  const { getWhatsAppClient } = await import('../../../infra/service-registry.js');
  const waClient = getWhatsAppClient();
  const botAccount = waClient?.getAccountInfo();
  if (botAccount?.phoneNumber) {
    botFilter.botNumber = botAccount.phoneNumber;
  }

  const [
    totalChats,
    activeChats24h,
    aiActiveChats,
    humanActiveChats,
    pausedChats,
    resolvedChats,
    messagesToday,
    avgResponseTime,
    tokenUsage,
    unseenChats,
  ] = await Promise.all([
    prisma.chat.count(),
    prisma.chat.count({ where: { lastMessageAt: { gte: yesterday } } }),
    prisma.chat.count({ where: { status: ChatStatus.AI_ACTIVE } }),
    prisma.chat.count({ where: { status: ChatStatus.HUMAN_ACTIVE } }),
    prisma.chat.count({ where: { status: ChatStatus.PAUSED } }),
    prisma.chat.count({ where: { status: ChatStatus.RESOLVED } }),
    prisma.message.count({ where: { createdAt: { gte: today } } }),
    prisma.aiLog.aggregate({
      where: { createdAt: { gte: today }, success: true },
      _avg: { responseTime: true },
    }),
    prisma.tokenUsage.findUnique({ where: { date: today } }),
    prisma.chat.count({ where: { ...botFilter, unreadCount: { gt: 0 } } }),
  ]);

  res.json({
    success: true,
    data: {
      totalChats,
      activeChats24h,
      aiActiveChats,
      humanActiveChats,
      pausedChats,
      resolvedChats,
      messagesToday,
      avgResponseTimeMs: Math.round(avgResponseTime._avg.responseTime || 0),
      tokenUsageToday: tokenUsage?.totalTokens || 0,
      costToday: tokenUsage?.totalCost || 0,
      unseenChats,
    },
  });
}));

// Dashboard metrics (charts data)
router.get('/metrics', asyncHandler(async (req: Request, res: Response) => {
  const days = parseInt(req.query.days as string) || 7;
  const startDate = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

  // Use raw SQL for proper date grouping — Prisma groupBy on DateTime
  // groups by exact timestamp which is useless for charts
  const [tokenUsageByDay, responseTimeByDay, handoffCount, failureCount, totalAiCalls] = await Promise.all([
    prisma.tokenUsage.findMany({
      where: { date: { gte: startDate } },
      orderBy: { date: 'asc' },
    }),
    prisma.$queryRaw<Array<{ date: string; avg_response_time: number; count: bigint }>>`
      SELECT
        DATE("createdAt") as date,
        AVG("responseTime") as avg_response_time,
        COUNT(*)::int as count
      FROM "AiLog"
      WHERE "createdAt" >= ${startDate}
      GROUP BY DATE("createdAt")
      ORDER BY date ASC
    `,
    prisma.auditLog.count({
      where: {
        action: 'TAKEOVER_ACTIVATED',
        createdAt: { gte: startDate },
      },
    }),
    prisma.aiLog.count({
      where: {
        success: false,
        createdAt: { gte: startDate },
      },
    }),
    prisma.aiLog.count({
      where: { createdAt: { gte: startDate } },
    }),
  ]);

  res.json({
    success: true,
    data: {
      tokenUsageByDay,
      responseTimeByDay: responseTimeByDay.map((r) => ({
        date: r.date,
        avgResponseTimeMs: Math.round(Number(r.avg_response_time) || 0),
        count: Number(r.count),
      })),
      handoffRate: totalAiCalls > 0 ? (handoffCount / totalAiCalls * 100).toFixed(1) : 0,
      failureRate: totalAiCalls > 0 ? (failureCount / totalAiCalls * 100).toFixed(1) : 0,
      totalAiCalls,
      handoffCount,
      failureCount,
    },
  });
}));

// API Key rotation stats
router.get('/api-keys', asyncHandler(async (_req: Request, res: Response) => {
  const { getGeminiProvider } = await import('../../../infra/service-registry.js');
  const provider = getGeminiProvider();

  if (!provider) {
    res.json({ success: true, data: null });
    return;
  }

  const stats = provider.getKeyStats();
  res.json({ success: true, data: stats });
}));

export default router;
