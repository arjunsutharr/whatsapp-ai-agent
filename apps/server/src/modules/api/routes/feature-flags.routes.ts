import { Router, type Request, type Response } from 'express';
import { prisma } from '@repo/database';
import { updateFeatureFlagSchema, AUDIT_ACTIONS } from '@repo/shared';
import { authMiddleware } from '../middleware/auth.js';
import { validate, asyncHandler } from '../middleware/validate.js';

const router = Router();
router.use(authMiddleware);

function paramKey(req: Request): string {
  const key = req.params.key;
  return Array.isArray(key) ? key[0] : key;
}

// List all feature flags
router.get('/', asyncHandler(async (_req: Request, res: Response) => {
  const flags = await prisma.featureFlag.findMany({
    orderBy: { key: 'asc' },
  });
  res.json({ success: true, data: flags });
}));

// Update a feature flag
router.patch('/:key', validate(updateFeatureFlagSchema), asyncHandler(async (req: Request, res: Response) => {
  const key = paramKey(req);
  const { enabled } = (req as any).validatedBody;

  const existing = await prisma.featureFlag.findUnique({ where: { key } });
  if (!existing) {
    res.status(404).json({ success: false, error: 'Feature flag not found' });
    return;
  }

  const flag = await prisma.featureFlag.update({
    where: { key },
    data: { enabled },
  });

  await prisma.auditLog.create({
    data: {
      action: AUDIT_ACTIONS.FLAG_TOGGLED,
      details: { key, previousEnabled: existing.enabled, newEnabled: enabled },
      performedBy: 'admin',
    },
  });

  res.json({ success: true, data: flag });
}));

export default router;
