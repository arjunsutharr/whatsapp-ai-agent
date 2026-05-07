import Redis from 'ioredis';
import { randomUUID } from 'crypto';
import { createModuleLogger } from './logger.js';

const log = createModuleLogger('mutex');

// Lua script for safe release — only deletes if value matches (ownership check)
const RELEASE_SCRIPT = `
  if redis.call("get", KEYS[1]) == ARGV[1] then
    return redis.call("del", KEYS[1])
  else
    return 0
  end
`;

/**
 * Redis-backed per-chat conversation lock with automatic timeout.
 * Ensures only one AI generation runs per chat at a time.
 * Uses ownership tokens to prevent one caller from releasing another's lock.
 */
export class ChatMutex {
  private redis: Redis;
  private timeoutMs: number;
  private locks = new Map<string, string>(); // chatId → ownerToken

  constructor(redis: Redis, timeoutMs: number = 60000) {
    this.redis = redis;
    this.timeoutMs = timeoutMs;
  }

  /**
   * Acquire lock for a chat. Returns true if acquired, false if already held.
   * Stores a unique ownership token so only the acquirer can release.
   */
  async acquire(chatId: string): Promise<boolean> {
    const key = `mutex:chat:${chatId}`;
    const token = randomUUID();
    const result = await this.redis.set(key, token, 'PX', this.timeoutMs, 'NX');
    if (result === 'OK') {
      this.locks.set(chatId, token);
      log.debug({ chatId }, 'Mutex acquired');
      return true;
    }
    log.debug({ chatId }, 'Mutex already held');
    return false;
  }

  /**
   * Release lock for a chat — only if we still own it.
   * Safe against expired-then-reacquired locks.
   */
  async release(chatId: string): Promise<void> {
    const key = `mutex:chat:${chatId}`;
    const token = this.locks.get(chatId);
    if (!token) {
      log.debug({ chatId }, 'No local lock token — skipping release');
      return;
    }

    try {
      await this.redis.eval(RELEASE_SCRIPT, 1, key, token);
    } catch (err) {
      log.warn({ chatId, error: err instanceof Error ? err.message : String(err) }, 'Mutex release error');
    }

    this.locks.delete(chatId);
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
