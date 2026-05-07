import type { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { createModuleLogger } from '../../../infra/logger.js';

const log = createModuleLogger('auth');

function getJwtSecret(): string {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret === 'dev-secret-change-me') {
    if (process.env.NODE_ENV === 'production') {
      log.fatal('JWT_SECRET not set or using default in production — refusing to start');
      process.exit(1);
    }
    log.warn('Using insecure default JWT_SECRET — set JWT_SECRET env var for production');
    return 'dev-secret-change-me';
  }
  return secret;
}

const JWT_SECRET = getJwtSecret();

/**
 * JWT authentication middleware.
 * Verifies Bearer token from Authorization header.
 */
export function authMiddleware(req: Request, res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization;

  // Support token from query param (for SSE — EventSource can't set custom headers)
  const queryToken = req.query.token as string | undefined;

  let token: string | null = null;

  if (authHeader?.startsWith('Bearer ')) {
    token = authHeader.substring(7);
  } else if (queryToken) {
    token = queryToken;
  }

  if (!token) {
    res.status(401).json({ success: false, error: 'Missing or invalid authorization' });
    return;
  }

  try {
    const decoded = jwt.verify(token, JWT_SECRET) as { role: string; iat: number };
    (req as any).admin = decoded;
    next();
  } catch (error) {
    log.warn('Invalid JWT token');
    res.status(401).json({ success: false, error: 'Invalid or expired token' });
  }
}

/**
 * Generate a JWT token for admin login.
 */
export function generateToken(ttlHours: number = 24): string {
  return jwt.sign(
    { role: 'admin' },
    JWT_SECRET,
    { expiresIn: `${ttlHours}h` },
  );
}
