/**
 * Calculate human-like typing delay with variance.
 *
 * Formula:
 *   baseDelay = random(min, max)
 *   lengthBonus = wordCount * 30ms (capped at 1.5s)
 *   variance = random(-varianceMs, +varianceMs)
 *   total = clamp(baseDelay + lengthBonus + variance, 0.8s, 5s)
 */
export function calculateTypingDelay(
  responseText: string,
  options: {
    minMs: number;
    maxMs: number;
    varianceMs: number;
  },
): number {
  const { minMs, maxMs, varianceMs } = options;

  // Base random delay
  const baseDelay = minMs + Math.random() * (maxMs - minMs);

  // Length-based bonus (reduced from 60ms/word to 30ms/word, cap 1.5s)
  const wordCount = responseText.split(/\s+/).length;
  const lengthBonus = Math.min(wordCount * 30, 1500);

  // Random variance
  const variance = (Math.random() * 2 - 1) * varianceMs;

  // Clamp total (reduced from 1s-10s to 0.8s-5s)
  const total = Math.max(800, Math.min(5000, baseDelay + lengthBonus + variance));

  return Math.round(total);
}

/**
 * Intent-aware typing delay — different response types feel natural
 * at different speeds.
 */
export function calculateIntentDelay(
  responseText: string,
  responseType: 'greeting' | 'static' | 'cache' | 'booking' | 'ai' | 'fallback',
): number {
  const wordCount = responseText.split(/\s+/).length;
  const jitter = Math.random() * 300; // 0-300ms natural jitter

  switch (responseType) {
    case 'greeting':
      // Greetings should feel instant — 0.5-1s
      return Math.round(500 + jitter);

    case 'static':
    case 'cache':
      // Pre-computed answers — 0.8-1.5s
      return Math.round(800 + Math.min(wordCount * 20, 500) + jitter);

    case 'booking':
      // Booking confirmations — 1-2s
      return Math.round(1000 + Math.min(wordCount * 25, 800) + jitter);

    case 'fallback':
      // Fallback messages — 0.8-1.2s (quick acknowledgment)
      return Math.round(800 + jitter);

    case 'ai':
    default:
      // AI-generated — 1.5-4s based on length
      return Math.round(1500 + Math.min(wordCount * 30, 2000) + jitter);
  }
}

/**
 * Sleep for a given duration.
 */
export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

