import { createModuleLogger } from '../../infra/logger.js';

const log = createModuleLogger('whatsapp:batcher');

interface BatchEntry {
  texts: string[];
  timer: NodeJS.Timeout;
  resolve: (combinedText: string) => void;
}

/**
 * Batches rapid consecutive messages from the same chat into a single text.
 * If a customer sends multiple messages within batchWindowMs, they are
 * combined into one AI request instead of triggering separate replies.
 */
export class MessageBatcher {
  private batches = new Map<string, BatchEntry>();
  private windowMs: number;

  constructor(windowMs: number = 4000) {
    this.windowMs = windowMs;
  }

  /**
   * Add a message to the batch for a chat.
   * Returns a promise that resolves with the combined text
   * when the batch window expires (no new messages).
   */
  addMessage(chatId: string, text: string): Promise<string> {
    return new Promise((resolve) => {
      const existing = this.batches.get(chatId);

      if (existing) {
        // Add to existing batch and reset timer
        existing.texts.push(text);
        clearTimeout(existing.timer);

        existing.timer = setTimeout(() => {
          this.flushBatch(chatId);
        }, this.windowMs);

        // Update the resolve to the latest promise
        // (previous promises will be abandoned — only last one matters)
        existing.resolve = resolve;

        log.debug({ chatId, messageCount: existing.texts.length }, 'Message added to batch');
      } else {
        // Start new batch
        const timer = setTimeout(() => {
          this.flushBatch(chatId);
        }, this.windowMs);

        this.batches.set(chatId, {
          texts: [text],
          timer,
          resolve,
        });

        log.debug({ chatId }, 'New batch started');
      }
    });
  }

  private flushBatch(chatId: string): void {
    const batch = this.batches.get(chatId);
    if (!batch) return;

    const combinedText = batch.texts.join('\n');
    log.debug({ chatId, messageCount: batch.texts.length, combinedLength: combinedText.length }, 'Batch flushed');

    batch.resolve(combinedText);
    this.batches.delete(chatId);
  }

  /**
   * Check if a chat has a pending batch.
   */
  hasPendingBatch(chatId: string): boolean {
    return this.batches.has(chatId);
  }

  /**
   * Cancel a pending batch (e.g., on human takeover).
   */
  cancelBatch(chatId: string): void {
    const batch = this.batches.get(chatId);
    if (batch) {
      clearTimeout(batch.timer);
      this.batches.delete(chatId);
      log.debug({ chatId }, 'Batch cancelled');
    }
  }

  /**
   * Clean up all pending batches.
   */
  cleanup(): void {
    for (const [chatId, batch] of this.batches) {
      clearTimeout(batch.timer);
    }
    this.batches.clear();
  }
}
