import type Redis from 'ioredis';
import type { IntentClass } from '@repo/shared';
import { CACHEABLE_INTENTS } from '@repo/shared';
import { createModuleLogger } from '../../infra/logger.js';
import { formatDateInTz, getBusinessTimezone } from '../../infra/date-utils.js';

const log = createModuleLogger('ai:cache');

// Cache key prefix
const CACHE_PREFIX = 'ai:resp:';
// Analytics key prefix
const ANALYTICS_PREFIX = 'ai:cache:stats:';

interface CachedResponse {
  content: string;
  intent: string;
  createdAt: number;
  knowledgeVersion?: number;
}

export interface CacheAnalytics {
  hits: number;
  misses: number;
  hitRate: number;
  savedTokensEstimate: number;
}

/**
 * Redis-based semantic response cache.
 * Caches AI responses for repeated questions to avoid redundant Gemini calls.
 *
 * Key strategy (per user feedback):
 * - Semantic fingerprint: intent + sorted top keywords
 * - Language-aware: language code in key
 * - Knowledge-version-aware: invalidated when knowledge base changes
 *
 * Protections:
 * - Replay-safe writes (NX flag prevents duplicate concurrent writes)
 * - TTL-based expiry
 * - Manual invalidation on knowledge updates
 */
export class ResponseCache {
  private redis: Redis;
  private ttlSeconds: number;
  private knowledgeVersion: number = 0;

  constructor(redis: Redis, ttlMs: number = 3600000) {
    this.redis = redis;
    this.ttlSeconds = Math.floor(ttlMs / 1000);
  }

  /**
   * Check if a response is cached for this intent + keywords + language.
   */
  async get(
    intent: IntentClass,
    keywords: string[],
    language: string | null,
  ): Promise<string | null> {
    if (!this.isCacheable(intent)) return null;

    const key = this.buildKey(intent, keywords, language);

    try {
      const raw = await this.redis.get(key);
      if (!raw) {
        await this.trackMiss();
        return null;
      }

      const cached: CachedResponse = JSON.parse(raw);

      // Invalidate if knowledge version has changed
      if (cached.knowledgeVersion !== undefined && cached.knowledgeVersion < this.knowledgeVersion) {
        await this.redis.del(key);
        log.debug({ key }, 'Cache invalidated — knowledge version changed');
        await this.trackMiss();
        return null;
      }

      await this.trackHit();
      log.debug({ key, intent }, 'Cache hit');
      return cached.content;
    } catch (err) {
      log.warn({ error: err instanceof Error ? err.message : String(err) }, 'Cache get error');
      return null;
    }
  }

  /**
   * Store a response in cache.
   * Uses NX flag for replay-safe writes — prevents duplicate concurrent writes.
   */
  async set(
    intent: IntentClass,
    keywords: string[],
    language: string | null,
    content: string,
  ): Promise<void> {
    if (!this.isCacheable(intent)) return;
    if (!content || content.length < 10) return; // Don't cache very short/empty responses

    const key = this.buildKey(intent, keywords, language);
    const value: CachedResponse = {
      content,
      intent,
      createdAt: Date.now(),
      knowledgeVersion: this.knowledgeVersion,
    };

    try {
      // NX = only set if not exists (replay-safe)
      await this.redis.set(key, JSON.stringify(value), 'EX', this.ttlSeconds, 'NX');
      log.debug({ key, intent, ttl: this.ttlSeconds }, 'Cache set');
    } catch (err) {
      log.warn({ error: err instanceof Error ? err.message : String(err) }, 'Cache set error');
    }
  }

  /**
   * Invalidate ALL cached responses.
   * Called when knowledge base is updated.
   */
  async invalidateAll(): Promise<void> {
    this.knowledgeVersion++;

    try {
      // Scan and delete all cache keys (safe for large key sets)
      let cursor = '0';
      do {
        const [nextCursor, keys] = await this.redis.scan(
          cursor, 'MATCH', `${CACHE_PREFIX}*`, 'COUNT', 100,
        );
        cursor = nextCursor;
        if (keys.length > 0) {
          await this.redis.del(...keys);
        }
      } while (cursor !== '0');

      log.info({ version: this.knowledgeVersion }, 'All response cache invalidated');
    } catch (err) {
      log.warn({ error: err instanceof Error ? err.message : String(err) }, 'Cache invalidation error');
    }
  }

  /**
   * Get cache analytics.
   */
  async getAnalytics(): Promise<CacheAnalytics> {
    try {
      const today = formatDateInTz(new Date(), await getBusinessTimezone());
      const [hits, misses] = await Promise.all([
        this.redis.get(`${ANALYTICS_PREFIX}hits:${today}`),
        this.redis.get(`${ANALYTICS_PREFIX}misses:${today}`),
      ]);

      const hitsNum = parseInt(hits || '0', 10);
      const missesNum = parseInt(misses || '0', 10);
      const total = hitsNum + missesNum;

      return {
        hits: hitsNum,
        misses: missesNum,
        hitRate: total > 0 ? hitsNum / total : 0,
        // Rough estimate: each cached response saves ~500 tokens
        savedTokensEstimate: hitsNum * 500,
      };
    } catch {
      return { hits: 0, misses: 0, hitRate: 0, savedTokensEstimate: 0 };
    }
  }

  // ===== Private Methods =====

  private isCacheable(intent: IntentClass): boolean {
    return (CACHEABLE_INTENTS as readonly string[]).includes(intent);
  }

  /**
   * Build a cache key from intent + sorted keywords + language.
   * Semantic fingerprint approach — similar questions produce the same key.
   */
  private buildKey(intent: IntentClass, keywords: string[], language: string | null): string {
    const lang = language || 'en';
    const kwPart = keywords
      .map((k) => k.toLowerCase().trim())
      .sort()
      .join(':');
    return `${CACHE_PREFIX}${lang}:${intent}:${kwPart}`;
  }

  private async trackHit(): Promise<void> {
    try {
      const today = formatDateInTz(new Date(), await getBusinessTimezone());
      const key = `${ANALYTICS_PREFIX}hits:${today}`;
      await this.redis.incr(key);
      await this.redis.expire(key, 86400 * 2); // Keep 2 days
    } catch { /* non-critical */ }
  }

  private async trackMiss(): Promise<void> {
    try {
      const today = formatDateInTz(new Date(), await getBusinessTimezone());
      const key = `${ANALYTICS_PREFIX}misses:${today}`;
      await this.redis.incr(key);
      await this.redis.expire(key, 86400 * 2);
    } catch { /* non-critical */ }
  }
}
