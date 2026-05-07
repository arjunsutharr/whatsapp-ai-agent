import { Router, type Request, type Response } from 'express';
import bcrypt from 'bcryptjs';
import { prisma } from '@repo/database';
import { loginSchema } from '@repo/shared';
import { validate } from '../middleware/validate.js';
import { generateToken } from '../middleware/auth.js';
import { createModuleLogger } from '../../../infra/logger.js';

const log = createModuleLogger('routes:auth');
const router = Router();

// Simple in-memory rate limiting for login
const loginAttempts = new Map<string, { count: number; resetAt: number }>();

router.post('/login', validate(loginSchema), async (req: Request, res: Response) => {
  const ip = req.ip || 'unknown';

  // Rate limiting: 5 attempts per 15 minutes
  const now = Date.now();
  const attempts = loginAttempts.get(ip);
  if (attempts && attempts.count >= 5 && now < attempts.resetAt) {
    res.status(429).json({ success: false, error: 'Too many login attempts. Try again later.' });
    return;
  }

  const { password } = (req as any).validatedBody;
  const adminPassword = process.env.ADMIN_PASSWORD;

  if (!adminPassword) {
    log.error('ADMIN_PASSWORD not set in environment');
    res.status(500).json({ success: false, error: 'Server configuration error' });
    return;
  }

  // Simple password comparison (not hashed in env for simplicity)
  if (password !== adminPassword) {
    // Track failed attempt
    const current = loginAttempts.get(ip) || { count: 0, resetAt: now + 15 * 60 * 1000 };
    current.count++;
    loginAttempts.set(ip, current);

    log.warn({ ip }, 'Failed login attempt');
    res.status(401).json({ success: false, error: 'Invalid password' });
    return;
  }

  // Get session TTL from settings
  const settings = await prisma.settings.findUnique({ where: { id: 'default' } });
  const ttlHours = settings?.adminSessionTtlHours || 24;

  const token = generateToken(ttlHours);

  // Reset login attempts on success
  loginAttempts.delete(ip);

  log.info({ ip }, 'Admin logged in');
  res.json({ success: true, data: { token, expiresIn: `${ttlHours}h` } });
});

export default router;
