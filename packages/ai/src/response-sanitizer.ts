/**
 * Sanitizes AI responses before sending to WhatsApp.
 * Prevents: long responses, system prompt leakage, excessive formatting,
 * repeated paragraphs, and inappropriate content patterns.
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

    // Remove excessive markdown that WhatsApp doesn't render well
    result = this.cleanMarkdown(result);

    // Remove repeated paragraphs/sentences
    result = this.removeRepeats(result);

    // Strip "As an AI..." prefixes
    result = this.removeAIPrefixes(result);

    // Remove excessive emoji
    result = this.limitEmoji(result);

    // Enforce max length
    result = this.enforceMaxLength(result);

    // Final cleanup
    result = result.trim();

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

    // Convert markdown links to plain text
    text = text.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');

    // Remove code blocks
    text = text.replace(/```[\s\S]*?```/g, '');
    text = text.replace(/`([^`]+)`/g, '$1');

    // Remove horizontal rules
    text = text.replace(/^[-*_]{3,}$/gm, '');

    // Remove bullet point markers but keep the text
    text = text.replace(/^[\s]*[-*+]\s+/gm, '• ');

    return text;
  }

  private removeRepeats(text: string): string {
    const sentences = text.split(/[.!?]+/).map((s) => s.trim()).filter(Boolean);
    const seen = new Set<string>();
    const unique: string[] = [];

    for (const sentence of sentences) {
      const normalized = sentence.toLowerCase().replace(/\s+/g, ' ');
      if (!seen.has(normalized)) {
        seen.add(normalized);
        unique.push(sentence);
      }
    }

    return unique.join('. ') + (text.endsWith('.') || text.endsWith('!') || text.endsWith('?') ? '' : '.');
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
    // Match emoji sequences
    const emojiRegex = /[\u{1F600}-\u{1F64F}\u{1F300}-\u{1F5FF}\u{1F680}-\u{1F6FF}\u{1F1E0}-\u{1F1FF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]/gu;
    const emojis = text.match(emojiRegex) || [];

    // If more than 3 emoji, keep only first 2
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

    // Try to cut at sentence boundary
    const truncated = text.substring(0, this.maxLength);
    const lastSentenceEnd = Math.max(
      truncated.lastIndexOf('.'),
      truncated.lastIndexOf('!'),
      truncated.lastIndexOf('?'),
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
