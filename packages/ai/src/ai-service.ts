import type { AIProvider, GenerateParams, AIResponse, ConversationMessage } from '@repo/shared';

interface AIServiceOptions {
  provider: AIProvider;
  fallbackMessage: string;
  maxRetries: number;
}

/**
 * High-level AI service that handles retry logic and graceful fallback.
 * Does NOT auto-fallback to expensive models — retries the same provider,
 * then returns a fallback message + flags for handoff.
 */
export class AIService {
  private provider: AIProvider;
  private fallbackMessage: string;
  private maxRetries: number;

  constructor(options: AIServiceOptions) {
    this.provider = options.provider;
    this.fallbackMessage = options.fallbackMessage;
    this.maxRetries = options.maxRetries;
  }

  async generate(params: GenerateParams): Promise<AIResponse> {
    let lastError: Error | null = null;

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      try {
        return await this.provider.generateResponse(params);
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        const msg = lastError.message.toLowerCase();

        // Don't retry on non-transient errors
        if (msg.includes('circuit breaker is open')) break;
        if (msg.includes('resource_exhausted') || msg.includes('quota') || msg.includes('429')) break;
        if (msg.includes('safety') || msg.includes('blocked') || msg.includes('harm')) break;
        if (msg.includes('invalid') && msg.includes('key')) break;

        // Retry on transient failures and timeouts
        if (attempt < this.maxRetries) {
          const delay = Math.pow(2, attempt) * 1000;
          await new Promise((resolve) => setTimeout(resolve, delay));
        }
      }
    }

    // All retries failed — return graceful fallback
    return {
      content: this.fallbackMessage,
      promptTokens: 0,
      completionTokens: 0,
      model: params.model,
      provider: this.provider.name,
      confidence: 0,
      finishReason: 'ERROR',
    };
  }

  getProvider(): AIProvider {
    return this.provider;
  }
}
