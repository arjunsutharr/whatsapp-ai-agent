import { Router, type Request, type Response } from 'express';
import { prisma } from '@repo/database';
import { createKnowledgeSchema, updateKnowledgeSchema } from '@repo/shared';
import { authMiddleware } from '../middleware/auth.js';
import { validate, asyncHandler } from '../middleware/validate.js';
import { getResponseCache } from '../../../infra/service-registry.js';

const router = Router();
router.use(authMiddleware);

function paramId(req: Request): string {
  const id = req.params.id;
  return Array.isArray(id) ? id[0] : id;
}

// List all knowledge entries
router.get('/', asyncHandler(async (req: Request, res: Response) => {
  const category = req.query.category as string | undefined;
  const enabled = req.query.enabled;

  const where: any = {};
  if (category) where.category = category;
  if (enabled !== undefined) where.enabled = enabled === 'true';

  const entries = await prisma.knowledgeEntry.findMany({
    where,
    orderBy: [{ category: 'asc' }, { priority: 'desc' }, { createdAt: 'desc' }],
  });

  res.json({ success: true, data: entries, total: entries.length });
}));

// Get categories summary
router.get('/categories', asyncHandler(async (_req: Request, res: Response) => {
  const categories = await prisma.knowledgeEntry.groupBy({
    by: ['category'],
    _count: true,
  });

  res.json({
    success: true,
    data: categories.map((c) => ({ category: c.category, count: c._count })),
  });
}));

// Search knowledge (used by RAG pipeline)
router.get('/search', asyncHandler(async (req: Request, res: Response) => {
  const q = req.query.q as string;
  if (!q) {
    res.status(400).json({ success: false, error: 'Query parameter "q" is required' });
    return;
  }

  const entries = await prisma.knowledgeEntry.findMany({
    where: {
      enabled: true,
      OR: [
        { question: { contains: q, mode: 'insensitive' } },
        { answer: { contains: q, mode: 'insensitive' } },
        { keywords: { hasSome: q.toLowerCase().split(/\s+/) } },
      ],
    },
    orderBy: { priority: 'desc' },
    take: 5,
  });

  res.json({ success: true, data: entries });
}));

// Create knowledge entry
router.post('/', validate(createKnowledgeSchema), asyncHandler(async (req: Request, res: Response) => {
  const data = (req as any).validatedBody;

  const entry = await prisma.knowledgeEntry.create({
    data: {
      ...data,
      keywords: data.keywords || [],
    },
  });

  await prisma.auditLog.create({
    data: {
      action: 'KNOWLEDGE_CREATED',
      details: { entryId: entry.id, category: entry.category, question: entry.question },
      performedBy: 'admin',
    },
  });

  // Invalidate response cache — prevents stale FAQ responses
  getResponseCache()?.invalidateAll().catch(() => {});

  res.status(201).json({ success: true, data: entry });
}));

// Update knowledge entry (with version history)
router.put('/:id', validate(updateKnowledgeSchema), asyncHandler(async (req: Request, res: Response) => {
  const id = paramId(req);
  const data = (req as any).validatedBody;

  const existing = await prisma.knowledgeEntry.findUnique({ where: { id } });
  if (!existing) {
    res.status(404).json({ success: false, error: 'Knowledge entry not found' });
    return;
  }

  // Store previous version snapshot before updating
  const entry = await prisma.knowledgeEntry.update({
    where: { id },
    data: {
      ...data,
      version: { increment: 1 },
      previousData: {
        question: existing.question,
        answer: existing.answer,
        keywords: existing.keywords,
        category: existing.category,
        version: existing.version,
        updatedAt: existing.updatedAt.toISOString(),
      },
    },
  });

  await prisma.auditLog.create({
    data: {
      action: 'KNOWLEDGE_UPDATED',
      details: { entryId: entry.id, version: entry.version },
      performedBy: 'admin',
    },
  });

  // Invalidate response cache
  getResponseCache()?.invalidateAll().catch(() => {});

  res.json({ success: true, data: entry });
}));

// Delete knowledge entry
router.delete('/:id', asyncHandler(async (req: Request, res: Response) => {
  const id = paramId(req);

  const existing = await prisma.knowledgeEntry.findUnique({ where: { id } });
  if (!existing) {
    res.status(404).json({ success: false, error: 'Knowledge entry not found' });
    return;
  }

  await prisma.knowledgeEntry.delete({ where: { id } });

  await prisma.auditLog.create({
    data: {
      action: 'KNOWLEDGE_DELETED',
      details: { entryId: id, question: existing.question },
      performedBy: 'admin',
    },
  });

  // Invalidate response cache
  getResponseCache()?.invalidateAll().catch(() => {});

  res.json({ success: true, message: 'Deleted' });
}));

export default router;
