import type { ResponseCache } from '../modules/ai/response-cache.js';
import type { GeminiProvider } from '@repo/ai';
import type { WhatsAppClient } from '../modules/whatsapp/client.js';
import type Redis from 'ioredis';

/**
 * Module-level registry for shared service instances.
 * Used to give routes access to services initialized in index.ts
 * without prop-drilling through every router.
 */
let _responseCache: ResponseCache | null = null;
let _geminiProvider: GeminiProvider | null = null;
let _whatsappClient: WhatsAppClient | null = null;
let _redis: Redis | null = null;
let _geminiApiKeys: string[] = [];

export function setResponseCache(cache: ResponseCache): void {
  _responseCache = cache;
}

export function getResponseCache(): ResponseCache | null {
  return _responseCache;
}

export function setGeminiProvider(provider: GeminiProvider): void {
  _geminiProvider = provider;
}

export function getGeminiProvider(): GeminiProvider | null {
  return _geminiProvider;
}

export function setWhatsAppClient(client: WhatsAppClient): void {
  _whatsappClient = client;
}

export function getWhatsAppClient(): WhatsAppClient | null {
  return _whatsappClient;
}

export function setRedis(redis: Redis): void {
  _redis = redis;
}

export function getRedis(): Redis | null {
  return _redis;
}

export function setGeminiApiKeys(keys: string[]): void {
  _geminiApiKeys = keys;
}

export function getGeminiApiKeys(): string[] {
  return _geminiApiKeys;
}
