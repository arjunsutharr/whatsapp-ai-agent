import { createModuleLogger } from '../../infra/logger.js';

const log = createModuleLogger('whatsapp:batcher');

interface BatchEntry {
  texts: string[];
  timer: NodeJS.Timeout;
  resolvers: Array<(combinedText: string) => void>;
}

/**
 * Batches rapid consecutive messages from the same chat into a single text.
 * If a customer sends multiple messages within batchWindowMs, they are
 * combined into one AI request instead of triggering separate replies.
 *
 * All callers' promises resolve with the same combined text when the batch flushes.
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
   * ALL callers for the same batch receive the combined text.
   */
  addMessage(chatId: string, text: string): Promise<string> {
    return new Promise((resolve) => {
      const existing = this.batches.get(chatId);

      if (existing) {
        existing.texts.push(text);
        existing.resolvers.push(resolve);
        clearTimeout(existing.timer);

        existing.timer = setTimeout(() => {
          this.flushBatch(chatId);
        }, this.windowMs);

        log.debug({ chatId, messageCount: existing.texts.length }, 'Message added to batch');
      } else {
        const timer = setTimeout(() => {
          this.flushBatch(chatId);
        }, this.windowMs);

        this.batches.set(chatId, {
          texts: [text],
          timer,
          resolvers: [resolve],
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

    // Resolve the FIRST caller with the combined text.
    // Subsequent callers get empty string — pipeline will short-circuit them.
    const [first, ...rest] = batch.resolvers;
    first(combinedText);
    for (const resolver of rest) {
      resolver('');
    }

    this.batches.delete(chatId);
  }

  hasPendingBatch(chatId: string): boolean {
    return this.batches.has(chatId);
  }

  /**
   * Cancel a pending batch (e.g., on human takeover).
   * Resolves all pending promises with empty string so handlers don't hang.
   */
  cancelBatch(chatId: string): void {
    const batch = this.batches.get(chatId);
    if (batch) {
      clearTimeout(batch.timer);
      for (const resolver of batch.resolvers) {
        resolver('');
      }
      this.batches.delete(chatId);
      log.debug({ chatId }, 'Batch cancelled — all promises resolved');
    }
  }

  cleanup(): void {
    for (const [_chatId, batch] of this.batches) {
      clearTimeout(batch.timer);
      for (const resolver of batch.resolvers) {
        resolver('');
      }
    }
    this.batches.clear();
  }
}
