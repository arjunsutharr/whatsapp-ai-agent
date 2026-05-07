/**
 * Sanitizes AI responses before sending to WhatsApp.
 * Prevents: long responses, system prompt leakage, excessive formatting,
 * repeated paragraphs, and inappropriate content patterns.
 *
 * Preserves WhatsApp-compatible formatting: *bold*, _italic_, ~strikethrough~
 */
export class ResponseSanitizer {
  private maxLength: number;

  constructor(maxLength: number = 500) {
    this.maxLength = maxLength;
  }

  sanitize(response: string): string {
    let result = response;

    // Remove system prompt leakage patterns
    result = this.removeLeakage(result);

    // Clean markdown — keep WhatsApp-compatible formatting
    result = this.cleanMarkdown(result);

    // Remove repeated paragraphs/sentences
    result = this.removeRepeats(result);

    // Strip "As an AI..." prefixes
    result = this.removeAIPrefixes(result);

    // Remove excessive emoji
    result = this.limitEmoji(result);

    // Enforce max length
    result = this.enforceMaxLength(result);

    // Final cleanup — collapse multiple blank lines
    result = result.replace(/\n{3,}/g, '\n\n').trim();

    return result;
  }

  private removeLeakage(text: string): string {
    const leakagePatterns = [
      /system prompt:?.*/gi,
      /my instructions (are|say|tell).*/gi,
      /I was (told|instructed|programmed) to.*/gi,
      /according to my (rules|instructions|guidelines).*/gi,
    ];

    for (const pattern of leakagePatterns) {
      text = text.replace(pattern, '');
    }
    return text;
  }

  private cleanMarkdown(text: string): string {
    // Remove headers (WhatsApp doesn't render #)
    text = text.replace(/^#{1,6}\s+/gm, '');

    // Convert markdown links [text](url) → text (url)
    text = text.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1 ($2)');

    // Remove code blocks but keep content
    text = text.replace(/```[\s\S]*?```/g, (match) => {
      return match.replace(/```\w*\n?/g, '').replace(/```/g, '');
    });

    // Keep inline code backticks — WhatsApp supports them
    // (don't strip single backtick wrapping)

    // Remove horizontal rules
    text = text.replace(/^[-*_]{3,}$/gm, '');

    // Convert numbered lists to cleaner format
    text = text.replace(/^\s*\d+\.\s+/gm, '• ');

    // Convert unordered list markers to bullet
    text = text.replace(/^\s*[-*+]\s+/gm, '• ');

    // KEEP WhatsApp-compatible formatting: *bold*, _italic_, ~strikethrough~
    // These are NOT stripped

    return text;
  }

  /**
   * Remove repeated sentences/paragraphs.
   * Supports English (.!?) and Hindi (।) sentence delimiters.
   */
  private removeRepeats(text: string): string {
    // Split on sentence-ending punctuation including Hindi purna viram
    const sentences = text.split(/(?<=[.!?।])\s+/).map((s) => s.trim()).filter(Boolean);

    if (sentences.length <= 1) return text;

    const seen = new Set<string>();
    const unique: string[] = [];

    for (const sentence of sentences) {
      const normalized = sentence.toLowerCase().replace(/\s+/g, ' ').trim();
      if (!seen.has(normalized)) {
        seen.add(normalized);
        unique.push(sentence);
      }
    }

    return unique.join(' ');
  }

  private removeAIPrefixes(text: string): string {
    const prefixes = [
      /^As an AI(?: assistant)?,?\s*/i,
      /^I'm an AI(?: assistant)?,?\s*/i,
      /^As a language model,?\s*/i,
      /^As an artificial intelligence,?\s*/i,
    ];

    for (const prefix of prefixes) {
      text = text.replace(prefix, '');
    }

    // Capitalize first letter after removal
    if (text.length > 0) {
      text = text.charAt(0).toUpperCase() + text.slice(1);
    }

    return text;
  }

  private limitEmoji(text: string): string {
    const emojiRegex = /[\u{1F600}-\u{1F64F}\u{1F300}-\u{1F5FF}\u{1F680}-\u{1F6FF}\u{1F1E0}-\u{1F1FF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]/gu;
    const emojis = text.match(emojiRegex) || [];

    if (emojis.length > 3) {
      let emojiCount = 0;
      text = text.replace(emojiRegex, (match) => {
        emojiCount++;
        return emojiCount <= 2 ? match : '';
      });
    }

    return text;
  }

  private enforceMaxLength(text: string): string {
    if (text.length <= this.maxLength) return text;

    const truncated = text.substring(0, this.maxLength);

    // Try to cut at sentence boundary (including Hindi purna viram)
    const lastSentenceEnd = Math.max(
      truncated.lastIndexOf('.'),
      truncated.lastIndexOf('!'),
      truncated.lastIndexOf('?'),
      truncated.lastIndexOf('।'),
    );

    if (lastSentenceEnd > this.maxLength * 0.5) {
      return truncated.substring(0, lastSentenceEnd + 1);
    }

    // Cut at word boundary
    const lastSpace = truncated.lastIndexOf(' ');
    if (lastSpace > this.maxLength * 0.7) {
      return truncated.substring(0, lastSpace) + '...';
    }

    return truncated + '...';
  }
}
