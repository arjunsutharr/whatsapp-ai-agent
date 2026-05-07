import { prisma } from '@repo/database';
import { createModuleLogger } from '../../infra/logger.js';

const log = createModuleLogger('knowledge:retriever');

export interface RetrievedKnowledge {
  entries: Array<{
    id: string;
    category: string;
    question: string;
    answer: string;
    priority: number;
  }>;
  context: string; // Combined text for prompt injection
}

/**
 * Lightweight PostgreSQL-based knowledge retriever.
 * Uses keyword matching + text search — no vector DB needed.
 *
 * Search strategy:
 * 1. Exact keyword match (highest priority)
 * 2. Question text contains query words
 * 3. Answer text contains query words
 *
 * Results are ranked by priority, then relevance score.
 */
export class KnowledgeRetriever {
  /**
   * Retrieve relevant knowledge entries for a user query.
   * Returns empty if no relevant knowledge found.
   */
  async retrieve(query: string, language?: string, maxResults: number = 3): Promise<RetrievedKnowledge> {
    const words = this.extractKeywords(query);

    if (words.length === 0) {
      return { entries: [], context: '' };
    }

    // Search with multiple strategies
    const [keywordMatches, textMatches] = await Promise.all([
      this.searchByKeywords(words, language),
      this.searchByText(query, words, language),
    ]);

    // Merge and deduplicate by ID, preserving priority order
    const seen = new Set<string>();
    const merged = [];

    for (const entry of [...keywordMatches, ...textMatches]) {
      if (!seen.has(entry.id)) {
        seen.add(entry.id);
        merged.push(entry);
      }
    }

    // Sort by priority (higher first), take top results
    const results = merged
      .sort((a, b) => b.priority - a.priority)
      .slice(0, maxResults);

    if (results.length === 0) {
      return { entries: [], context: '' };
    }

    // Build context string for prompt injection
    const context = results
      .map((e) => `Q: ${e.question}\nA: ${e.answer}`)
      .join('\n\n');

    log.debug({ query, resultCount: results.length, words }, 'Knowledge retrieved');

    return {
      entries: results.map((e) => ({
        id: e.id,
        category: e.category,
        question: e.question,
        answer: e.answer,
        priority: e.priority,
      })),
      context,
    };
  }

  /**
   * Search by keyword array overlap.
   */
  private async searchByKeywords(words: string[], language?: string) {
    const where: any = {
      enabled: true,
      keywords: { hasSome: words },
    };
    if (language) where.language = language;

    return prisma.knowledgeEntry.findMany({
      where,
      orderBy: { priority: 'desc' },
      take: 5,
    });
  }

  /**
   * Search by text content matching.
   */
  private async searchByText(query: string, words: string[], language?: string) {
    const orConditions = [
      { question: { contains: query, mode: 'insensitive' as const } },
      { answer: { contains: query, mode: 'insensitive' as const } },
      ...words.map((word) => ({
        question: { contains: word, mode: 'insensitive' as const },
      })),
    ];

    const where: any = {
      enabled: true,
      OR: orConditions,
    };
    if (language) where.language = language;

    return prisma.knowledgeEntry.findMany({
      where,
      orderBy: { priority: 'desc' },
      take: 5,
    });
  }

  /**
   * Extract meaningful keywords from a query.
   * Removes stop words and normalizes.
   */
  private extractKeywords(query: string): string[] {
    const stopWords = new Set([
      'the', 'a', 'an', 'is', 'are', 'was', 'were', 'be', 'been', 'being',
      'have', 'has', 'had', 'do', 'does', 'did', 'will', 'would', 'could',
      'should', 'may', 'might', 'can', 'shall', 'must', 'need',
      'i', 'you', 'he', 'she', 'it', 'we', 'they', 'me', 'him', 'her',
      'my', 'your', 'his', 'its', 'our', 'their',
      'this', 'that', 'these', 'those', 'what', 'which', 'who', 'whom',
      'and', 'but', 'or', 'nor', 'not', 'so', 'yet', 'for', 'at', 'by',
      'in', 'on', 'to', 'of', 'from', 'with', 'about', 'up', 'out',
      'how', 'when', 'where', 'why',
      'kya', 'hai', 'hain', 'ka', 'ke', 'ki', 'ko', 'se', 'mein', 'par',
      'aur', 'ya', 'kaise', 'kab', 'kahan', 'kaun', 'kaunsa',
      'please', 'thanks', 'thank', 'hello', 'hi', 'hey', 'ok', 'okay',
      'mujhe', 'aapka', 'aapke', 'aapki', 'hum', 'tum', 'woh', 'yeh',
    ]);

    return query
      .toLowerCase()
      .replace(/[^\w\s]/g, '')
      .split(/\s+/)
      .filter((w) => w.length > 2 && !stopWords.has(w));
  }
}
