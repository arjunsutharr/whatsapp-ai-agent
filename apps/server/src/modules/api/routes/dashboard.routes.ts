import { Router, type Request, type Response } from 'express';
import { prisma, ChatStatus } from '@repo/database';
import { authMiddleware } from '../middleware/auth.js';

const router = Router();
router.use(authMiddleware);

// Dashboard statistics
router.get('/stats', async (_req: Request, res: Response) => {
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const yesterday = new Date(today.getTime() - 24 * 60 * 60 * 1000);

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
    },
  });
});

// Dashboard metrics (charts data)
router.get('/metrics', async (req: Request, res: Response) => {
  const days = parseInt(req.query.days as string) || 7;
  const startDate = new Date();
  startDate.setDate(startDate.getDate() - days);

  const [tokenUsageByDay, aiLogsByDay, handoffCount, failureCount] = await Promise.all([
    prisma.tokenUsage.findMany({
      where: { date: { gte: startDate } },
      orderBy: { date: 'asc' },
    }),
    prisma.aiLog.groupBy({
      by: ['createdAt'],
      where: { createdAt: { gte: startDate } },
      _avg: { responseTime: true },
      _count: true,
    }),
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
  ]);

  const totalAiCalls = await prisma.aiLog.count({
    where: { createdAt: { gte: startDate } },
  });

  res.json({
    success: true,
    data: {
      tokenUsageByDay,
      responseTimeByDay: aiLogsByDay,
      handoffRate: totalAiCalls > 0 ? (handoffCount / totalAiCalls * 100).toFixed(1) : 0,
      failureRate: totalAiCalls > 0 ? (failureCount / totalAiCalls * 100).toFixed(1) : 0,
      totalAiCalls,
      handoffCount,
      failureCount,
    },
  });
});

export default router;
