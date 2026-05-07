import type { Request, Response } from 'express';
import { createModuleLogger } from '../../../infra/logger.js';
import type { SSEEventType } from '@repo/shared';

const log = createModuleLogger('sse');

interface SSEClient {
  id: string;
  res: Response;
  connectedAt: Date;
}

/**
 * Server-Sent Events manager for real-time dashboard updates.
 * Supports multiple concurrent dashboard clients with heartbeat keepalive.
 */
export class SSEManager {
  private clients: Map<string, SSEClient> = new Map();
  private heartbeatInterval: NodeJS.Timeout | null = null;

  constructor() {
    // Heartbeat every 30s to keep connections alive
    this.heartbeatInterval = setInterval(() => {
      this.broadcast('connection:status', { type: 'heartbeat', timestamp: new Date() });
    }, 30000);
  }

  /**
   * Handle new SSE connection from dashboard.
   */
  handleConnection(req: Request, res: Response): void {
    const clientId = `sse-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no', // Disable nginx buffering
    });

    // Send initial connection event
    res.write(`data: ${JSON.stringify({ type: 'connected', clientId })}\n\n`);

    const client: SSEClient = { id: clientId, res, connectedAt: new Date() };
    this.clients.set(clientId, client);

    log.info({ clientId, totalClients: this.clients.size }, 'SSE client connected');

    // Handle client disconnect
    req.on('close', () => {
      this.clients.delete(clientId);
      log.info({ clientId, totalClients: this.clients.size }, 'SSE client disconnected');
    });
  }

  /**
   * Broadcast an event to all connected dashboard clients.
   */
  broadcast(type: SSEEventType | string, data: unknown): void {
    const event = JSON.stringify({ type, data, timestamp: new Date() });
    const deadClients: string[] = [];

    for (const [id, client] of this.clients) {
      try {
        client.res.write(`event: ${type}\ndata: ${event}\n\n`);
      } catch {
        deadClients.push(id);
      }
    }

    // Clean up dead connections
    for (const id of deadClients) {
      this.clients.delete(id);
    }
  }

  /**
   * Get current client count.
   */
  getClientCount(): number {
    return this.clients.size;
  }

  /**
   * Cleanup on shutdown.
   */
  cleanup(): void {
    if (this.heartbeatInterval) {
      clearInterval(this.heartbeatInterval);
    }
    for (const [, client] of this.clients) {
      try {
        client.res.end();
      } catch {
        // Ignore
      }
    }
    this.clients.clear();
  }
}
