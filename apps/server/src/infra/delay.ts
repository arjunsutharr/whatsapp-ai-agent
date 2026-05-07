/**
 * Calculate human-like typing delay with variance.
 *
 * Formula:
 *   baseDelay = random(min, max)
 *   lengthBonus = wordCount * 60ms (capped at 3s)
 *   variance = random(-varianceMs, +varianceMs)
 *   total = clamp(baseDelay + lengthBonus + variance, 1s, 10s)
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

  // Length-based bonus
  const wordCount = responseText.split(/\s+/).length;
  const lengthBonus = Math.min(wordCount * 60, 3000);

  // Random variance
  const variance = (Math.random() * 2 - 1) * varianceMs;

  // Clamp total
  const total = Math.max(1000, Math.min(10000, baseDelay + lengthBonus + variance));

  return Math.round(total);
}

/**
 * Sleep for a given duration.
 */
export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
