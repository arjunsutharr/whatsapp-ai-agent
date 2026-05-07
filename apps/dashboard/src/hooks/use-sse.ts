'use client';

import { useEffect, useCallback, useRef, useState } from 'react';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

interface SSEOptions {
  token: string;
  onEvent: (type: string, data: unknown) => void;
  onConnectionChange?: (connected: boolean) => void;
}

/**
 * SSE hook with auto-reconnect and exponential backoff.
 */
export function useSSE({ token, onEvent, onConnectionChange }: SSEOptions) {
  const [connected, setConnected] = useState(false);
  const eventSourceRef = useRef<EventSource | null>(null);
  const reconnectAttempts = useRef(0);
  const reconnectTimer = useRef<NodeJS.Timeout | null>(null);

  const connect = useCallback(() => {
    if (eventSourceRef.current) {
      eventSourceRef.current.close();
    }

    // SSE doesn't support custom headers natively, so we pass token as query param
    const url = `${API_URL}/api/events?token=${encodeURIComponent(token)}`;
    const es = new EventSource(url);
    eventSourceRef.current = es;

    es.onopen = () => {
      setConnected(true);
      onConnectionChange?.(true);
      reconnectAttempts.current = 0;
    };

    es.onmessage = (event) => {
      try {
        const parsed = JSON.parse(event.data);
        onEvent(parsed.type, parsed.data);
      } catch {
        // Ignore malformed events
      }
    };

    // Listen for specific event types
    const eventTypes = [
      'chat:new', 'chat:updated', 'message:new', 'draft:new',
      'takeover:triggered', 'connection:status', 'budget:warning', 'circuit:status',
      'whatsapp:qr',
    ];

    for (const type of eventTypes) {
      es.addEventListener(type, (event: MessageEvent) => {
        try {
          const parsed = JSON.parse(event.data);
          onEvent(type, parsed.data || parsed);
        } catch {
          // Ignore
        }
      });
    }

    es.onerror = () => {
      setConnected(false);
      onConnectionChange?.(false);
      es.close();

      // Exponential backoff reconnect
      const delay = Math.min(Math.pow(2, reconnectAttempts.current) * 1000, 30000);
      reconnectAttempts.current++;

      reconnectTimer.current = setTimeout(() => {
        connect();
      }, delay);
    };
  }, [token, onEvent, onConnectionChange]);

  useEffect(() => {
    if (token) {
      connect();
    }

    return () => {
      if (eventSourceRef.current) {
        eventSourceRef.current.close();
      }
      if (reconnectTimer.current) {
        clearTimeout(reconnectTimer.current);
      }
    };
  }, [token, connect]);

  return { connected };
}
