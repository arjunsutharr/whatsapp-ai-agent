import Redis from 'ioredis';
import { createModuleLogger } from './logger.js';

const log = createModuleLogger('mutex');

/**
 * Redis-backed per-chat conversation lock with automatic timeout.
 * Ensures only one AI generation runs per chat at a time.
 * Auto-releases after timeoutMs to prevent deadlocks from crashes.
 */
export class ChatMutex {
  private redis: Redis;
  private timeoutMs: number;

  constructor(redis: Redis, timeoutMs: number = 60000) {
    this.redis = redis;
    this.timeoutMs = timeoutMs;
  }

  /**
   * Acquire lock for a chat. Returns true if acquired, false if already held.
   */
  async acquire(chatId: string): Promise<boolean> {
    const key = `mutex:chat:${chatId}`;
    const result = await this.redis.set(key, Date.now().toString(), 'PX', this.timeoutMs, 'NX');
    if (result === 'OK') {
      log.debug({ chatId }, 'Mutex acquired');
      return true;
    }
    log.debug({ chatId }, 'Mutex already held');
    return false;
  }

  /**
   * Release lock for a chat.
   */
  async release(chatId: string): Promise<void> {
    const key = `mutex:chat:${chatId}`;
    await this.redis.del(key);
    log.debug({ chatId }, 'Mutex released');
  }

  /**
   * Wait for lock to become available, then acquire it.
   * Polls every 200ms, gives up after maxWaitMs.
   */
  async acquireWithWait(chatId: string, maxWaitMs: number = 30000): Promise<boolean> {
    const start = Date.now();
    while (Date.now() - start < maxWaitMs) {
      const acquired = await this.acquire(chatId);
      if (acquired) return true;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    log.warn({ chatId, maxWaitMs }, 'Mutex acquisition timed out');
    return false;
  }
}
