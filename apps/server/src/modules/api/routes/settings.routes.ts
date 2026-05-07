import { Router, type Request, type Response } from 'express';
import { prisma } from '@repo/database';
import { updateSettingsSchema, updateBusinessProfileSchema } from '@repo/shared';
import { authMiddleware } from '../middleware/auth.js';
import { validate, asyncHandler } from '../middleware/validate.js';

const router = Router();
router.use(authMiddleware);

// Get current settings
router.get('/', asyncHandler(async (_req: Request, res: Response) => {
  const settings = await prisma.settings.findUnique({ where: { id: 'default' } });
  res.json({ success: true, data: settings });
}));

// Update settings
router.put('/', validate(updateSettingsSchema), asyncHandler(async (req: Request, res: Response) => {
  const data = (req as any).validatedBody;

  const settings = await prisma.settings.update({
    where: { id: 'default' },
    data,
  });

  await prisma.auditLog.create({
    data: {
      action: 'SETTINGS_UPDATED',
      details: data,
      performedBy: 'admin',
    },
  });

  res.json({ success: true, data: settings });
}));

// Get business profile
router.get('/business-profile', asyncHandler(async (_req: Request, res: Response) => {
  const profile = await prisma.businessProfile.findUnique({ where: { id: 'default' } });
  res.json({ success: true, data: profile });
}));

// Update business profile
router.put('/business-profile', validate(updateBusinessProfileSchema), asyncHandler(async (req: Request, res: Response) => {
  const data = (req as any).validatedBody;

  const profile = await prisma.businessProfile.update({
    where: { id: 'default' },
    data,
  });

  await prisma.auditLog.create({
    data: {
      action: 'SETTINGS_UPDATED',
      details: { businessProfile: data },
      performedBy: 'admin',
    },
  });

  res.json({ success: true, data: profile });
}));

export default router;
