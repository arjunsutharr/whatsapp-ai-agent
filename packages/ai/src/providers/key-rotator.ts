import { GoogleGenerativeAI } from '@google/generative-ai';

export interface KeyStats {
  index: number;
  label: string;
  totalRequests: number;
  totalTokens: number;
  failures: number;
  lastUsed: number | null;
  exhausted: boolean;
  exhaustedAt: number | null;
}

export interface KeyRotatorStats {
  activeKeyIndex: number;
  activeKeyLabel: string;
  totalKeys: number;
  exhaustedKeys: number;
  keys: KeyStats[];
}

/**
 * Manages multiple Gemini API keys with automatic rotation.
 *
 * When a key's quota is exhausted (429 / RESOURCE_EXHAUSTED error),
 * the rotator marks it as exhausted and switches to the next available key.
 * Keys auto-recover after a configurable cooldown period.
 *
 * Usage tracking is maintained in-memory for dashboard display.
 */
export class KeyRotator {
  private keys: Array<{
    apiKey: string;
    client: GoogleGenerativeAI;
    stats: KeyStats;
  }>;
  private activeIndex: number = 0;
  private cooldownMs: number;

  constructor(apiKeys: string[], cooldownMs: number = 60 * 60 * 1000) {
    if (apiKeys.length === 0) {
      throw new Error('KeyRotator requires at least one API key');
    }

    this.cooldownMs = cooldownMs;
    this.keys = apiKeys.map((key, i) => ({
      apiKey: key,
      client: new GoogleGenerativeAI(key),
      stats: {
        index: i,
        label: `Key ${i + 1}`,
        totalRequests: 0,
        totalTokens: 0,
        failures: 0,
        lastUsed: null,
        exhausted: false,
        exhaustedAt: null,
      },
    }));
  }

  /**
   * Get the currently active GoogleGenerativeAI client.
   * Automatically skips exhausted keys.
   */
  getActiveClient(): GoogleGenerativeAI {
    this.tryRecoverKeys();

    // Find next non-exhausted key starting from activeIndex
    const startIndex = this.activeIndex;
    for (let i = 0; i < this.keys.length; i++) {
      const idx = (startIndex + i) % this.keys.length;
      if (!this.keys[idx].stats.exhausted) {
        this.activeIndex = idx;
        return this.keys[idx].client;
      }
    }

    // All keys exhausted — use the first one anyway (will likely fail but gives proper error)
    this.activeIndex = 0;
    return this.keys[0].client;
  }

  /**
   * Get the active key index (0-based).
   */
  getActiveKeyIndex(): number {
    return this.activeIndex;
  }

  /**
   * Record a successful request on the active key.
   */
  recordSuccess(tokensUsed: number): void {
    const key = this.keys[this.activeIndex];
    key.stats.totalRequests++;
    key.stats.totalTokens += tokensUsed;
    key.stats.lastUsed = Date.now();
  }

  /**
   * Record a failure on the active key.
   * If it's a quota exhaustion error, mark the key and rotate.
   */
  recordFailure(error: unknown): void {
    const key = this.keys[this.activeIndex];
    key.stats.failures++;
    key.stats.lastUsed = Date.now();

    if (this.isQuotaError(error)) {
      key.stats.exhausted = true;
      key.stats.exhaustedAt = Date.now();
      this.rotateToNextKey();
    }
  }

  /**
   * Force rotate to the next available key.
   */
  rotateToNextKey(): void {
    const startIndex = this.activeIndex;
    for (let i = 1; i <= this.keys.length; i++) {
      const idx = (startIndex + i) % this.keys.length;
      if (!this.keys[idx].stats.exhausted) {
        this.activeIndex = idx;
        return;
      }
    }
    // All keys exhausted — stay on current
  }

  /**
   * Get stats for all keys (for dashboard API).
   */
  getStats(): KeyRotatorStats {
    this.tryRecoverKeys();
    return {
      activeKeyIndex: this.activeIndex,
      activeKeyLabel: this.keys[this.activeIndex].stats.label,
      totalKeys: this.keys.length,
      exhaustedKeys: this.keys.filter((k) => k.stats.exhausted).length,
      keys: this.keys.map((k) => ({ ...k.stats })),
    };
  }

  /**
   * Check if all keys are exhausted.
   */
  allExhausted(): boolean {
    this.tryRecoverKeys();
    return this.keys.every((k) => k.stats.exhausted);
  }

  // ===== Private Methods =====

  /**
   * Detect quota exhaustion errors from Gemini API.
   * Google returns 429 or errors with "RESOURCE_EXHAUSTED" / "quota" in the message.
   */
  private isQuotaError(error: unknown): boolean {
    if (!error) return false;

    const message = error instanceof Error ? error.message : String(error);
    const lower = message.toLowerCase();

    return (
      lower.includes('resource_exhausted') ||
      lower.includes('quota') ||
      lower.includes('429') ||
      lower.includes('rate limit') ||
      lower.includes('too many requests')
    );
  }

  /**
   * Auto-recover keys whose cooldown period has expired.
   */
  private tryRecoverKeys(): void {
    const now = Date.now();
    for (const key of this.keys) {
      if (key.stats.exhausted && key.stats.exhaustedAt) {
        if (now - key.stats.exhaustedAt >= this.cooldownMs) {
          key.stats.exhausted = false;
          key.stats.exhaustedAt = null;
        }
      }
    }
  }
}
