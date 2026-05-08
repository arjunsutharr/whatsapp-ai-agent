import { prisma } from '@repo/database';
import type { IntentClass, IntentResult } from '@repo/shared';
import { GREETING_RESPONSES, CACHEABLE_INTENTS } from '@repo/shared';
import { createModuleLogger } from '../../infra/logger.js';

const log = createModuleLogger('ai:static-responder');

export interface StaticResponse {
  content: string;
  intent: IntentClass;
  source: 'greeting' | 'knowledge';
  knowledgeEntryId?: string;
}

/**
 * Static response layer — answers common intents WITHOUT calling Gemini.
 * Sits BEFORE AI generation in the pipeline fallback hierarchy:
 *
 *   Static FAQ → Cached Response → Gemini Flash → Human Handoff
 *
 * Supports:
 * - Multilingual greetings (pre-authored templates)
 * - Knowledge base exact/fuzzy/alias matching
 * - Language-aware response selection
 */
export class StaticResponder {
  /**
   * Try to answer the message statically without AI.
   * Returns null if no static response is appropriate.
   */
  async tryRespond(
    intentResult: IntentResult,
    text: string,
    language: string | null,
  ): Promise<StaticResponse | null> {
    // Only attempt static responses for cacheable intents
    if (!this.isStaticEligible(intentResult.intent)) {
      return null;
    }

    // 1. Greetings — always static
    if (intentResult.intent === 'greeting') {
      return this.handleGreeting(language);
    }

    // 2. FAQ / Pricing — try knowledge base match
    if (intentResult.intent === 'faq' || intentResult.intent === 'pricing') {
      return this.handleKnowledgeMatch(text, intentResult);
    }

    return null;
  }

  private isStaticEligible(intent: IntentClass): boolean {
    return (CACHEABLE_INTENTS as readonly string[]).includes(intent);
  }

  /**
   * Return a multilingual greeting response.
   * Uses pre-authored templates — no AI call needed.
   */
  private handleGreeting(language: string | null): StaticResponse {
    const lang = language || 'en';
    const greetings = GREETING_RESPONSES[lang] || GREETING_RESPONSES['en'];
    const content = greetings[Math.floor(Math.random() * greetings.length)];

    log.debug({ language: lang }, 'Static greeting response');
    return { content, intent: 'greeting', source: 'greeting' };
  }

  /**
   * Try to match user query against knowledge base entries.
   * Supports: exact match, keyword overlap, fuzzy/alias matching.
   * Returns null if no high-confidence match found.
   */
  private async handleKnowledgeMatch(
    text: string,
    intentResult: IntentResult,
  ): Promise<StaticResponse | null> {
    const keywords = intentResult.keywords;
    if (keywords.length === 0) return null;

    // Strategy 1: Exact keyword match (highest confidence)
    const exactMatches = await prisma.knowledgeEntry.findMany({
      where: {
        enabled: true,
        keywords: { hasSome: keywords },
      },
      orderBy: [{ priority: 'desc' }, { updatedAt: 'desc' }],
      take: 3,
    });

    // Score matches by keyword overlap
    const scored = exactMatches.map((entry) => {
      const entryKeywords = entry.keywords.map((k: string) => k.toLowerCase());
      const overlapCount = keywords.filter((kw) => entryKeywords.includes(kw)).length;
      const overlapRatio = overlapCount / Math.max(keywords.length, 1);
      return { entry, overlapCount, overlapRatio };
    });

    // Only use static response if keyword overlap is high enough
    const bestMatch = scored.sort((a, b) => {
      // Primary: overlap ratio; Secondary: priority
      if (b.overlapRatio !== a.overlapRatio) return b.overlapRatio - a.overlapRatio;
      return b.entry.priority - a.entry.priority;
    })[0];

    if (bestMatch && bestMatch.overlapRatio >= 0.5 && bestMatch.overlapCount >= 1) {
      log.debug(
        { keywords, matchId: bestMatch.entry.id, overlapRatio: bestMatch.overlapRatio },
        'Static knowledge match',
      );
      return {
        content: bestMatch.entry.answer,
        intent: intentResult.intent,
        source: 'knowledge',
        knowledgeEntryId: bestMatch.entry.id,
      };
    }

    // Strategy 2: Question text fuzzy match
    const fuzzyMatch = await this.fuzzyQuestionMatch(text);
    if (fuzzyMatch) {
      return {
        content: fuzzyMatch.answer,
        intent: intentResult.intent,
        source: 'knowledge',
        knowledgeEntryId: fuzzyMatch.id,
      };
    }

    return null;
  }

  /**
   * Fuzzy match: check if the user's question text closely matches
   * a knowledge entry question (case-insensitive contains).
   */
  private async fuzzyQuestionMatch(text: string) {
    // Normalize query for matching
    const normalized = text.toLowerCase().replace(/[?!.,'"""'']/g, '').trim();
    if (normalized.length < 5) return null;

    const candidates = await prisma.knowledgeEntry.findMany({
      where: {
        enabled: true,
        question: { contains: normalized, mode: 'insensitive' },
      },
      orderBy: [{ priority: 'desc' }, { updatedAt: 'desc' }],
      take: 1,
    });

    return candidates[0] || null;
  }
}
