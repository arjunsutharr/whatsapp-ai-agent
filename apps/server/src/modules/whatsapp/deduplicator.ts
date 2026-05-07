import Redis from 'ioredis';
import { createModuleLogger } from '../../infra/logger.js';

const log = createModuleLogger('whatsapp:dedup');

/**
 * Redis-backed message deduplicator.
 * Prevents processing duplicate Baileys events.
 * Uses Redis SETNX with TTL — survives server restarts.
 */
export class MessageDeduplicator {
  private redis: Redis;
  private ttlSeconds: number;

  constructor(redis: Redis, ttlSeconds: number = 300) {
    this.redis = redis;
    this.ttlSeconds = ttlSeconds;
  }

  /**
   * Check if a message has already been processed.
   * Returns true if this is the first time seeing this messageId.
   * Returns false if already processed (duplicate).
   */
  async isNew(messageId: string): Promise<boolean> {
    const key = `dedup:${messageId}`;
    const result = await this.redis.set(key, '1', 'EX', this.ttlSeconds, 'NX');

    if (result === 'OK') {
      return true; // First time — process it
    }

    log.debug({ messageId }, 'Duplicate message detected — skipping');
    return false; // Already processed
  }
}
