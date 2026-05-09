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
   * NOTE: Language filter removed — knowledge is always in English,
   * the AI handles responding in the user's language.
   */
  async retrieve(query: string, _language?: string, maxResults: number = 3): Promise<RetrievedKnowledge> {
    const words = this.extractKeywords(query);

    if (words.length === 0) {
      return { entries: [], context: '' };
    }

    const stemmedWords = this.expandWithStems(words);

    // Search with multiple strategies — no language filter
    const [keywordMatches, textMatches] = await Promise.all([
      this.searchByKeywords(stemmedWords),
      this.searchByText(query, stemmedWords),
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

    log.debug({ query, resultCount: results.length, words: stemmedWords }, 'Knowledge retrieved');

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
   * Search by keyword array overlap — no language filter.
   */
  private async searchByKeywords(words: string[]) {
    return prisma.knowledgeEntry.findMany({
      where: {
        enabled: true,
        keywords: { hasSome: words },
      },
      orderBy: { priority: 'desc' },
      take: 5,
    });
  }

  /**
   * Search by text content matching — no language filter.
   */
  private async searchByText(query: string, words: string[]) {
    const orConditions = [
      { question: { contains: query, mode: 'insensitive' as const } },
      { answer: { contains: query, mode: 'insensitive' as const } },
      ...words.map((word) => ({
        question: { contains: word, mode: 'insensitive' as const },
      })),
      ...words.map((word) => ({
        answer: { contains: word, mode: 'insensitive' as const },
      })),
    ];

    return prisma.knowledgeEntry.findMany({
      where: {
        enabled: true,
        OR: orConditions,
      },
      orderBy: { priority: 'desc' },
      take: 5,
    });
  }

  /**
   * Expand words with basic English stems and Hindi/Hinglish synonyms for better recall.
   * e.g. "teachers" → ["teachers", "teacher"], "yog" → ["yog", "yoga"]
   */
  private expandWithStems(words: string[]): string[] {
    // Hindi/Hinglish ↔ English synonym pairs (domain-specific)
    const synonymGroups = [
      ['yoga', 'yog', 'yoga'],
      ['class', 'classes', 'batch', 'session', 'sessions'],
      ['price', 'prices', 'pricing', 'fees', 'fee', 'cost', 'charges', 'rate', 'rates'],
      ['timing', 'timings', 'time', 'samay', 'schedule'],
      ['teacher', 'teachers', 'guru', 'guruji', 'instructor', 'sir', 'madam'],
      ['meditation', 'dhyan', 'dhyana'],
      ['wellness', 'swasthya', 'health'],
      ['morning', 'subah', 'subha'],
      ['evening', 'shaam', 'sham'],
      ['location', 'jagah', 'address', 'pata', 'kahan'],
      ['appointment', 'booking', 'slot', 'milna'],
      ['cancel', 'cancellation', 'band', 'hata'],
      ['reschedule', 'change', 'badal', 'badalna'],
      ['today', 'aaj'],
      ['tomorrow', 'kal', 'agle'],
      ['open', 'khula', 'available', 'available'],
      ['closed', 'band', 'chhuti', 'holiday'],
    ];

    const expanded = new Set<string>();
    for (const word of words) {
      expanded.add(word);

      // Basic English suffix stripping
      if (word.endsWith('ers')) expanded.add(word.slice(0, -1)); // teachers → teacher
      if (word.endsWith('es')) expanded.add(word.slice(0, -2)); // classes → class
      if (word.endsWith('s') && !word.endsWith('ss')) expanded.add(word.slice(0, -1)); // timings → timing
      if (word.endsWith('ing')) expanded.add(word.slice(0, -3)); // teaching → teach
      if (word.endsWith('tion')) expanded.add(word.slice(0, -4)); // meditation → meditat
      if (word.endsWith('ness')) expanded.add(word.slice(0, -4)); // wellness → well

      // Synonym expansion — add all synonyms if word matches any group
      for (const group of synonymGroups) {
        if (group.includes(word)) {
          for (const synonym of group) {
            expanded.add(synonym);
          }
        }
      }
    }
    return Array.from(expanded).filter((w) => w.length > 2);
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
      'how', 'when', 'where', 'why', 'all',
      'kya', 'hai', 'hain', 'ka', 'ke', 'ki', 'ko', 'se', 'mein', 'par',
      'aur', 'ya', 'kaise', 'kab', 'kahan', 'kaun', 'kaunsa',
      'please', 'thanks', 'thank', 'hello', 'hi', 'hey', 'ok', 'okay',
      'wanted', 'know', 'tell', 'told', 'said', 'also', 'just', 'like',
      'mujhe', 'aapka', 'aapke', 'aapki', 'hum', 'tum', 'woh', 'yeh',
      'batao', 'bataye', 'bataiye', 'bolo', 'boliye',
    ]);

    return query
      .toLowerCase()
      .replace(/[^\w\s]/g, '')
      .split(/\s+/)
      .filter((w) => w.length > 2 && !stopWords.has(w));
  }
}
