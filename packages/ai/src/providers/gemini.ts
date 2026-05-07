import {
  GoogleGenerativeAI,
  type GenerativeModel,
  type Content,
  type GenerateContentResult,
} from '@google/generative-ai';
import type { AIProvider, GenerateParams, AIResponse, ConversationMessage } from '@repo/shared';

export class GeminiProvider implements AIProvider {
  public readonly name = 'gemini';
  private client: GoogleGenerativeAI;

  constructor(apiKey: string) {
    this.client = new GoogleGenerativeAI(apiKey);
  }

  async isAvailable(): Promise<boolean> {
    try {
      const model = this.client.getGenerativeModel({ model: 'gemini-2.5-flash' });
      await model.generateContent('ping');
      return true;
    } catch {
      return false;
    }
  }

  async generateResponse(params: GenerateParams): Promise<AIResponse> {
    const { messages, systemPrompt, model, timeoutMs, maxOutputLength } = params;

    const genModel: GenerativeModel = this.client.getGenerativeModel({
      model,
      systemInstruction: systemPrompt,
      generationConfig: {
        maxOutputTokens: maxOutputLength ?? 500,
        temperature: 0.7,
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

      return {
        content: text,
        promptTokens: usage?.promptTokenCount ?? 0,
        completionTokens: usage?.candidatesTokenCount ?? 0,
        model,
        provider: this.name,
        confidence: this.estimateConfidence(text, response),
        finishReason: response.candidates?.[0]?.finishReason ?? 'STOP',
      };
    } catch (error: unknown) {
      clearTimeout(timeout);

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

  private estimateConfidence(text: string, _response: unknown): number {
    // Basic confidence heuristic — will be enhanced with structured output later
    if (!text || text.length < 10) return 0.3;
    if (text.includes("I'm not sure") || text.includes("I don't know")) return 0.4;
    if (text.includes('Let me connect you') || text.includes('team member')) return 0.5;
    return 0.85;
  }
}
