import { Router, type Request, type Response } from 'express';
import { prisma } from '@repo/database';
import { auditLogQuerySchema } from '@repo/shared';
import { authMiddleware } from '../middleware/auth.js';
import { validate, asyncHandler } from '../middleware/validate.js';

const router = Router();
router.use(authMiddleware);

// List audit logs with pagination and filtering
router.get('/', validate(auditLogQuerySchema, 'query'), asyncHandler(async (req: Request, res: Response) => {
  const { page, pageSize, action, startDate, endDate } = (req as any).validatedQuery;

  const where: any = {};
  if (action) where.action = action;
  if (startDate || endDate) {
    where.createdAt = {};
    if (startDate) where.createdAt.gte = new Date(startDate);
    if (endDate) where.createdAt.lte = new Date(endDate);
  }

  const [logs, total] = await Promise.all([
    prisma.auditLog.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * pageSize,
      take: pageSize,
      include: {
        chat: { select: { phoneNumber: true, customerName: true } },
      },
    }),
    prisma.auditLog.count({ where }),
  ]);

  res.json({
    success: true,
    data: logs,
    total,
    page,
    pageSize,
    totalPages: Math.ceil(total / pageSize),
  });
}));

// Get distinct action types (for filter dropdown)
router.get('/actions', asyncHandler(async (_req: Request, res: Response) => {
  const actions = await prisma.auditLog.groupBy({
    by: ['action'],
    _count: true,
    orderBy: { _count: { action: 'desc' } },
  });

  res.json({
    success: true,
    data: actions.map((a) => ({ action: a.action, count: a._count })),
  });
}));

export default router;
