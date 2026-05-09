import type { IntentClass, IntentResult } from '@repo/shared';
import { SPAM_PATTERNS, ESCALATION_INTENTS } from '@repo/shared';
import { createModuleLogger } from '../../infra/logger.js';

const log = createModuleLogger('ai:intent');

/**
 * Lightweight, rule-based intent classifier.
 * Runs BEFORE AI generation to enable:
 * - Static FAQ responses (skip AI)
 * - Cache lookups (skip AI)
 * - Spam bypass (skip AI)
 * - Frustration/escalation fast-track
 *
 * Intentionally avoids expensive NLP/AI calls.
 * Rule-based + keyword heuristics are sufficient for WhatsApp support.
 */
export class IntentClassifier {
  /**
   * Classify intent from user message text.
   * Returns intent + confidence + extracted keywords.
   */
  classify(text: string): IntentResult {
    const cleaned = text.trim();

    // 1. Spam/garbage detection — highest priority bypass
    if (this.isSpam(cleaned)) {
      return { intent: 'spam', confidence: 0.95, keywords: [] };
    }

    const lower = cleaned.toLowerCase();
    const words = lower.replace(/[^\w\s]/g, '').split(/\s+/).filter(Boolean);

    // 2. Escalation / human support — fast track
    const escalation = this.checkEscalation(lower);
    if (escalation) return escalation;

    // 3. Frustration detection — repeated confusion/anger → escalate faster
    const frustration = this.checkFrustration(lower);
    if (frustration) return frustration;

    // 4. Complaint
    const complaint = this.checkComplaint(lower);
    if (complaint) return complaint;

    // 5. Refund
    const refund = this.checkRefund(lower);
    if (refund) return refund;

    // 6. Pricing
    if (this.checkPricing(lower)) {
      return { intent: 'pricing', confidence: 0.85, keywords: this.extractTopKeywords(words, 3) };
    }

    // 7. Booking / scheduling
    if (this.checkBooking(lower)) {
      return { intent: 'booking', confidence: 0.85, keywords: this.extractTopKeywords(words, 3) };
    }

    // 8. Greeting — only if short message
    if (this.checkGreeting(lower, words)) {
      return { intent: 'greeting', confidence: 0.95, keywords: [] };
    }

    // 9. General help / support request — common Hindi/Hinglish/English help phrases
    if (this.checkGeneralHelp(lower)) {
      return { intent: 'faq', confidence: 0.8, keywords: this.extractTopKeywords(words, 3) };
    }

    // 10. FAQ — question patterns
    if (this.checkFAQ(lower)) {
      return { intent: 'faq', confidence: 0.75, keywords: this.extractTopKeywords(words, 3) };
    }

    // 11. General — fallback
    return { intent: 'general', confidence: 0.6, keywords: this.extractTopKeywords(words, 3) };
  }

  /**
   * Check if an intent should expand the context window
   * (escalations, complaints, refunds, active support need more history).
   */
  needsExpandedContext(intent: IntentClass): boolean {
    return ESCALATION_INTENTS.includes(intent as any) || intent === 'complaint' || intent === 'booking';
  }

  /**
   * Determine conversation mode from intent for prompt routing.
   */
  inferConversationMode(intent: IntentClass): string | null {
    switch (intent) {
      case 'faq':
      case 'pricing':
        return 'faq';
      case 'booking':
        return 'booking';
      case 'refund':
      case 'complaint':
        return 'support';
      case 'human_support':
      case 'escalation':
        return 'escalation';
      default:
        return null;
    }
  }

  // ===== Detection Methods =====

  private isSpam(text: string): boolean {
    if (!text || text.length === 0) return true;
    if (text.length > 2000) return true; // Abnormally long — likely spam

    for (const pattern of SPAM_PATTERNS) {
      if (pattern.test(text)) return true;
    }

    return false;
  }

  private checkEscalation(text: string): IntentResult | null {
    const patterns = [
      /\b(talk|speak|connect)\b.*(human|person|agent|someone|team|manager)/,
      /\b(customer\s*(care|service|support))\b/,
      /\b(real\s*person|not\s*a?\s*bot)\b/,
      /\b(insaan|vyakti|kisi\s*se\s*baat|kisi\s*se\s*milwao|kisi\s*ko\s*bhejo)\b/,
      /\b(help\s*chahiye\s*(urgent|jaldi|abhi)|urgent\s*help)\b/,
      /\b(manager\s*se|boss\s*se|owner\s*se)\b.*(baat|milwao|connect)/,
    ];
    if (patterns.some((p) => p.test(text))) {
      return { intent: 'human_support', confidence: 0.95, keywords: ['escalation'] };
    }
    return null;
  }

  private checkFrustration(text: string): IntentResult | null {
    const patterns = [
      /\b(already told|said before|keep asking|not listening|again and again)\b/i,
      /\b(pehle bhi bola|samajh nahi|phir se|baar baar)\b/i,
      /\b(useless|hopeless|frustrated|fed up|sick of)\b/i,
      /[!?]{3,}/, // Excessive punctuation → frustration
      /\b(wtf|ffs|omg)\b/i,
    ];
    if (patterns.some((p) => p.test(text))) {
      return { intent: 'human_support', confidence: 0.9, keywords: ['frustration'] };
    }
    return null;
  }

  private checkComplaint(text: string): IntentResult | null {
    const patterns = [
      /\b(complaint|complain|worst|terrible|horrible|pathetic|disgusting)\b/,
      /\b(very\s*(bad|poor|disappointing)|not\s*happy|waste\s*of)\b/,
      /\b(shikayat|bura|ghatiya|bekar)\b/,
    ];
    if (patterns.some((p) => p.test(text))) {
      return { intent: 'complaint', confidence: 0.9, keywords: ['complaint'] };
    }
    return null;
  }

  private checkRefund(text: string): IntentResult | null {
    const patterns = [
      /\b(refund|money\s*back|cancel\s*(my|the)?\s*(plan|subscription|membership)|charg(e|ed)\s*wrong)\b/,
      /\b(paisa\s*wapas|vapas)\b/,
    ];
    if (patterns.some((p) => p.test(text))) {
      return { intent: 'refund', confidence: 0.9, keywords: ['refund'] };
    }
    return null;
  }

  private checkPricing(text: string): boolean {
    return /\b(price|cost|fee|charge|kitna|paisa|rupee|subscription|plan|rate|rates)\b/.test(text);
  }

  private checkBooking(text: string): boolean {
    return /\b(book|appointment|join|register|enroll|slot|batch|schedule|timing|samay|class|classes|reschedule|available|availability|milna|milega|time.*milega|appointment.*book|book.*appointment|cancel.*appointment|appointment.*cancel|my.*appointment|mera.*appointment|kab.*mil|slot.*available|free.*slot|want.*talk|want.*meet|want.*consult|want.*visit|want.*come|want.*discuss|baat.*karni|milna.*hai|aana.*chahta|consultation|consult|meet.*you|visit.*you|talk.*to.*you|come.*there|session|can.*i.*come|i.*want.*to.*come|cancel\s*(it|that|this|those|them|karo|kar\s*do|booking)(\s+too)?|hata\s*do|cancel\s*kar\s*dijiye)\b/.test(text);
  }

  private checkGreeting(text: string, words: string[]): boolean {
    return (
      /^(hi|hello|hey|hii+|namaste|namaskar|hola|good\s*(morning|evening|afternoon|night)|shubh|suprabhat)\b/i.test(text) &&
      words.length <= 4
    );
  }

  /**
   * Detect general help/support requests in English, Hindi, and Hinglish.
   * These are messages where the user is asking for assistance but not
   * escalating to a human or making a specific complaint.
   */
  private checkGeneralHelp(text: string): boolean {
    return /\b(help|madad|sahayata|sahara|chahiye|chaiye|zaroorat|jaroorat|guide|batao|bataiye|batayen|samjhao|samjhaiye|jaankari|jankari|information|assist|guidance|support|need\s*help|help\s*(me|karo|kariye|kar\s*do|chahiye|chaiye)|mujhe.*help|mujhe.*madad|madad\s*(chahiye|chaiye|karo|kariye|kar\s*do)|kuch\s*(puchna|janna)|i\s*need|can\s*you\s*help|please\s*help|help\s*please|kya\s*kar\s*sakte|kya.*bata\s*sakte)\b/.test(text);
  }

  private checkFAQ(text: string): boolean {
    return /\b(what|who|how|where|when|why|tell\s*me|kya|kaun|kaise|kahan|kab|kidhar|owner|founder|runs|running|started|behind|chalata|malik|konsa|kaisa|kitna|kitne|batao|bataiye)\b/.test(text);
  }

  /**
   * Extract top N keywords from message words (excluding stop words).
   */
  private extractTopKeywords(words: string[], n: number): string[] {
    const stopWords = new Set([
      'the', 'a', 'an', 'is', 'are', 'was', 'were', 'be', 'been', 'being',
      'have', 'has', 'had', 'do', 'does', 'did', 'will', 'would', 'could',
      'should', 'may', 'might', 'can', 'shall', 'must', 'need',
      'i', 'you', 'he', 'she', 'it', 'we', 'they', 'me', 'him', 'her',
      'my', 'your', 'his', 'its', 'our', 'their',
      'and', 'but', 'or', 'not', 'so', 'for', 'at', 'by',
      'in', 'on', 'to', 'of', 'from', 'with', 'about',
      'how', 'when', 'where', 'why', 'what', 'which', 'who',
      'kya', 'hai', 'hain', 'ka', 'ke', 'ki', 'ko', 'se', 'mein',
      'please', 'thanks', 'thank', 'hello', 'hi', 'hey', 'ok', 'okay',
    ]);

    return words
      .filter((w) => w.length > 2 && !stopWords.has(w))
      .slice(0, n);
  }
}
