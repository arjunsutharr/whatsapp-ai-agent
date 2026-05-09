import {
  type GenerativeModel,
  type Content,
  type GenerateContentResult,
} from '@google/generative-ai';
import type { AIProvider, GenerateParams, AIResponse, ConversationMessage } from '@repo/shared';
import { KeyRotator, type KeyRotatorStats } from './key-rotator.js';

export class GeminiProvider implements AIProvider {
  public readonly name = 'gemini';
  private keyRotator: KeyRotator;

  constructor(apiKeys: string[], cooldownMs?: number) {
    this.keyRotator = new KeyRotator(apiKeys, cooldownMs);
  }

  async isAvailable(): Promise<boolean> {
    // Don't waste API quota on health pings — circuit breaker handles failures
    return !this.keyRotator.allExhausted();
  }

  /**
   * Get key usage stats for dashboard API.
   */
  getKeyStats(): KeyRotatorStats {
    return this.keyRotator.getStats();
  }

  async generateResponse(params: GenerateParams): Promise<AIResponse> {
    let { messages, systemPrompt, model, timeoutMs, maxOutputLength } = params;

    // Flash-only enforcement — prevent accidental Pro usage
    const ALLOWED_MODELS = ['gemini-2.5-flash', 'gemini-2.0-flash', 'gemini-1.5-flash'];
    if (!ALLOWED_MODELS.includes(model)) {
      model = 'gemini-2.5-flash';
    }

    // Get active client from key rotator
    const client = this.keyRotator.getActiveClient();

    const genModel: GenerativeModel = client.getGenerativeModel({
      model,
      systemInstruction: systemPrompt,
      generationConfig: {
        maxOutputTokens: maxOutputLength ?? 700,
        temperature: 0.75,
        topP: 0.9,
      },
    });

    const contents = this.buildContents(messages);

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const result: GenerateContentResult = await genModel.generateContent({
        contents,
      });

      clearTimeout(timeout);

      const response = result.response;
      const text = response.text();
      const usage = response.usageMetadata;

      const promptTokens = usage?.promptTokenCount ?? 0;
      const completionTokens = usage?.candidatesTokenCount ?? 0;

      // Record success with token count
      this.keyRotator.recordSuccess(promptTokens + completionTokens);

      return {
        content: text,
        promptTokens,
        completionTokens,
        model,
        provider: this.name,
        confidence: this.estimateConfidence(text, response),
        finishReason: response.candidates?.[0]?.finishReason ?? 'STOP',
      };
    } catch (error: unknown) {
      clearTimeout(timeout);

      // Record failure — KeyRotator auto-rotates on quota errors
      this.keyRotator.recordFailure(error);

      if (error instanceof Error && error.name === 'AbortError') {
        throw new Error(`Gemini request timed out after ${timeoutMs}ms`);
      }
      throw error;
    }
  }

  private buildContents(messages: ConversationMessage[]): Content[] {
    return messages
      .filter((m) => m.role !== 'system')
      .map((m) => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.content }],
      }));
  }

  /**
   * Heuristic-based confidence estimation.
   * Checks for hedging language, uncertainty, escalation, and response quality signals.
   */
  private estimateConfidence(text: string, _response: unknown): number {
    if (!text || text.length < 10) return 0.2;

    let score = 0.85;

    // Hedging / uncertainty language
    const hedgingPatterns = [
      /\bI('m| am) not (sure|certain|aware)\b/i,
      /\bI don'?t (know|have|think)\b/i,
      /\b(maybe|perhaps|possibly|might be|could be)\b/i,
      /\b(not sure|uncertain|unclear)\b/i,
      /\bI (think|believe|guess)\b/i,
      /\b(mujhe nahi pata|shayad|ho sakta hai)\b/i,
    ];
    for (const p of hedgingPatterns) {
      if (p.test(text)) { score -= 0.15; break; }
    }

    // Escalation to human = lower confidence (AI couldn't handle it)
    const escalationPatterns = [
      /\b(connect you|team member|contact us|reach out|call us)\b/i,
      /\b(team se baat|call kar)\b/i,
    ];
    for (const p of escalationPatterns) {
      if (p.test(text)) { score -= 0.1; break; }
    }

    // Very short response — might be incomplete
    if (text.length < 30) score -= 0.1;

    // Multiple question marks in response — AI is asking back instead of answering
    const questionMarks = (text.match(/\?/g) || []).length;
    if (questionMarks >= 2) score -= 0.1;

    // Apology patterns (usually means AI is struggling)
    if (/\b(sorry|apolog|maaf)\b/i.test(text)) score -= 0.05;

    // Very long response — may be over-explaining / hallucinating
    if (text.length > 800) score -= 0.05;

    return Math.max(0.1, Math.min(1.0, score));
  }
}
