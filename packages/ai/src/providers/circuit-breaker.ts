import type { AIProvider, GenerateParams, AIResponse } from '@repo/shared';
import { CIRCUIT_STATES } from '@repo/shared';

interface CircuitBreakerOptions {
  threshold: number;    // Failures before tripping
  resetMs: number;      // Time in OPEN state before trying HALF_OPEN
  onOpen?: () => void;  // Callback when circuit opens
  onClose?: () => void; // Callback when circuit closes
}

/**
 * Wraps any AIProvider with circuit breaker pattern.
 * States: CLOSED (normal) → OPEN (failing) → HALF_OPEN (testing)
 */
export class CircuitBreakerProvider implements AIProvider {
  public readonly name: string;
  private provider: AIProvider;
  private state: string = CIRCUIT_STATES.CLOSED;
  private failureCount = 0;
  private lastFailureTime = 0;
  private options: CircuitBreakerOptions;

  constructor(provider: AIProvider, options: CircuitBreakerOptions) {
    this.provider = provider;
    this.name = `circuit-breaker:${provider.name}`;
    this.options = options;
  }

  getState(): string {
    return this.state;
  }

  async isAvailable(): Promise<boolean> {
    if (this.state === CIRCUIT_STATES.OPEN) {
      // Check if reset time has passed
      if (Date.now() - this.lastFailureTime >= this.options.resetMs) {
        this.state = CIRCUIT_STATES.HALF_OPEN;
        return true;
      }
      return false;
    }
    return true;
  }

  async generateResponse(params: GenerateParams): Promise<AIResponse> {
    if (this.state === CIRCUIT_STATES.OPEN) {
      if (Date.now() - this.lastFailureTime >= this.options.resetMs) {
        this.state = CIRCUIT_STATES.HALF_OPEN;
      } else {
        throw new Error('Circuit breaker is OPEN — AI provider temporarily unavailable');
      }
    }

    try {
      const response = await this.provider.generateResponse(params);
      this.onSuccess();
      return response;
    } catch (error) {
      this.onFailure();
      throw error;
    }
  }

  private onSuccess(): void {
    if (this.state === CIRCUIT_STATES.HALF_OPEN) {
      this.state = CIRCUIT_STATES.CLOSED;
      this.failureCount = 0;
      this.options.onClose?.();
    }
    this.failureCount = 0;
  }

  private onFailure(): void {
    this.failureCount++;
    this.lastFailureTime = Date.now();

    if (this.failureCount >= this.options.threshold) {
      this.state = CIRCUIT_STATES.OPEN;
      this.options.onOpen?.();
    }
  }

  reset(): void {
    this.state = CIRCUIT_STATES.CLOSED;
    this.failureCount = 0;
    this.lastFailureTime = 0;
  }
}
