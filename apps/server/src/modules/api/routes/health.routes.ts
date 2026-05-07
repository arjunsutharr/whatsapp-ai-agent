import { Router, type Request, type Response } from 'express';
import { prisma } from '@repo/database';
import type { ConnectionStatus } from '@repo/shared';

const router = Router();

// Store connection status (set by WhatsApp client)
let connectionStatus: ConnectionStatus = {
  whatsapp: 'disconnected',
  database: 'disconnected',
  redis: 'disconnected',
  warming: false,
};

export function setConnectionStatus(status: Partial<ConnectionStatus>): void {
  connectionStatus = { ...connectionStatus, ...status };
}

// Root — API info
router.get('/', (_req: Request, res: Response) => {
  res.json({
    name: 'WhatsApp AI Agent API',
    version: '1.0.0',
    status: 'running',
    endpoints: {
      health: '/health',
      ready: '/ready',
      connection: '/connection',
      auth: '/api/auth/login',
      chats: '/api/chats',
      settings: '/api/settings',
      dashboard: '/api/dashboard/stats',
      events: '/api/events (SSE)',
    },
  });
});

// Liveness probe — always 200 if process is alive
router.get('/health', (_req: Request, res: Response) => {
  res.json({ status: 'ok', uptime: process.uptime() });
});

// Readiness probe — 200 only if all services are connected
router.get('/ready', async (_req: Request, res: Response) => {
  // Check database
  try {
    await prisma.$queryRaw`SELECT 1`;
    connectionStatus.database = 'connected';
  } catch {
    connectionStatus.database = 'disconnected';
  }

  const isReady =
    connectionStatus.whatsapp === 'connected' &&
    connectionStatus.database === 'connected' &&
    connectionStatus.redis === 'connected' &&
    !connectionStatus.warming;

  res.status(isReady ? 200 : 503).json({
    status: isReady ? 'ready' : 'not_ready',
    ...connectionStatus,
  });
});

// Connection status (for dashboard polling)
router.get('/connection', (_req: Request, res: Response) => {
  res.json({
    success: true,
    data: connectionStatus,
  });
});

export default router;
