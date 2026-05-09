import {
  makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
  makeCacheableSignalKeyStore,
  Browsers,
  type WASocket,
  type ConnectionState,
} from '@whiskeysockets/baileys';
import { prisma } from '@repo/database';
import { createModuleLogger } from '../../infra/logger.js';
import type { ConnectionStatus } from '@repo/shared';

const log = createModuleLogger('whatsapp:client');

export type WhatsAppConnectionState = ConnectionStatus['whatsapp'];

interface WhatsAppClientOptions {
  sessionDir: string;
  onMessage: (msg: unknown) => Promise<void>;
  onConnectionChange: (state: WhatsAppConnectionState) => void;
  onQR?: (qr: string) => void;
}

/**
 * Manages the Baileys WhatsApp connection with auto-reconnect,
 * exponential backoff, and session persistence.
 */
export class WhatsAppClient {
  private sock: WASocket | null = null;
  private options: WhatsAppClientOptions;
  private reconnectAttempts = 0;
  private maxReconnectAttempts = 10;
  private connectionState: WhatsAppConnectionState = 'disconnected';
  private isWarming = false;
  private warmupTimerId: NodeJS.Timeout | null = null;
  private latestQR: string | null = null;
  private isManualDisconnect = false;
  // In-memory LID → phone mapping (populated by contacts.upsert)
  private lidToPhoneMap = new Map<string, string>();
  private identityService: any = null; // Injected after construction

  constructor(options: WhatsAppClientOptions) {
    this.options = options;
  }

  /**
   * Inject IdentityService (called after construction to avoid circular deps).
   */
  setIdentityService(service: any): void {
    this.identityService = service;
  }

  async connect(): Promise<void> {
    log.info('Initializing WhatsApp connection...');

    const { state, saveCreds } = await useMultiFileAuthState(this.options.sessionDir);
    const { version } = await fetchLatestBaileysVersion();

    log.info({ version }, 'Using Baileys version');

    this.sock = makeWASocket({
      version,
      auth: {
        creds: state.creds,
        keys: makeCacheableSignalKeyStore(state.keys, log as any),
      },
      browser: Browsers.appropriate('Desktop'),
      printQRInTerminal: true,
      connectTimeoutMs: 120_000,
      generateHighQualityLinkPreview: false,
      syncFullHistory: false,
      markOnlineOnConnect: false,
    });

    // Save credentials on update
    this.sock.ev.on('creds.update', saveCreds);

    // Handle connection state changes
    this.sock.ev.on('connection.update', (update) => {
      this.handleConnectionUpdate(update);
    });

    // Handle incoming messages
    this.sock.ev.on('messages.upsert', async ({ messages, type }) => {
      if (type !== 'notify') return; // Only process new messages

      for (const msg of messages) {
        try {
          await this.options.onMessage(msg);
        } catch (error) {
          log.error({ error, messageId: msg.key.id }, 'Error processing message');
        }
      }
    });

    // Build LID → phone mapping from contacts
    this.sock.ev.on('contacts.upsert', (contacts) => {
      this.handleContactsUpsert(contacts);
    });
    this.sock.ev.on('contacts.update', (contacts) => {
      this.handleContactsUpsert(contacts);
    });
  }

  private handleConnectionUpdate(update: Partial<ConnectionState>): void {
    const { connection, lastDisconnect, qr } = update;

    if (qr) {
      log.info('QR Code generated — scan with WhatsApp');
      this.latestQR = qr;
      this.options.onQR?.(qr);
    }

    if (connection === 'close') {
      const statusCode = (lastDisconnect?.error as any)?.output?.statusCode;
      const shouldReconnect = statusCode !== DisconnectReason.loggedOut;

      log.warn({ statusCode, shouldReconnect, isManualDisconnect: this.isManualDisconnect }, 'Connection closed');

      this.updateConnectionState('disconnected');

      // Don't auto-reconnect if this was a manual disconnect (reconnect() handles it)
      if (this.isManualDisconnect) {
        log.info('Skipping auto-reconnect — manual disconnect in progress');
        return;
      }

      if (shouldReconnect && this.reconnectAttempts < this.maxReconnectAttempts) {
        this.reconnectWithBackoff();
      } else if (statusCode === DisconnectReason.loggedOut) {
        log.error('Logged out — session invalidated. Please re-scan QR code.');
      } else {
        log.error({ attempts: this.reconnectAttempts }, 'Max reconnect attempts reached');
      }
    } else if (connection === 'open') {
      log.info('✅ Connected to WhatsApp!');
      this.reconnectAttempts = 0;
      this.latestQR = null; // Clear QR on successful connection
      this.startWarmup();
    } else if (connection === 'connecting') {
      this.updateConnectionState('reconnecting');
    }
  }

  private reconnectWithBackoff(): void {
    this.reconnectAttempts++;
    const delay = Math.min(Math.pow(2, this.reconnectAttempts) * 1000, 30000);

    log.info({ attempt: this.reconnectAttempts, delayMs: delay }, 'Reconnecting...');
    this.updateConnectionState('reconnecting');

    setTimeout(() => {
      this.connect().catch((err) => {
        log.error({ error: err instanceof Error ? err.message : String(err) }, 'Reconnect failed');
        if (this.reconnectAttempts < this.maxReconnectAttempts) {
          this.reconnectWithBackoff();
        }
      });
    }, delay);
  }

  private startWarmup(): void {
    this.isWarming = true;
    this.updateConnectionState('warming');

    const warmupMs = parseInt(process.env.WARMUP_DELAY_MS || '10000', 10);
    log.info({ warmupMs }, 'Warmup period started — not processing messages');

    this.warmupTimerId = setTimeout(() => {
      this.isWarming = false;
      this.updateConnectionState('connected');
      log.info('Warmup complete — ready to process messages');
    }, warmupMs);
  }

  private updateConnectionState(state: WhatsAppConnectionState): void {
    this.connectionState = state;
    this.options.onConnectionChange(state);
  }

  getSocket(): WASocket | null {
    return this.sock;
  }

  getConnectionState(): WhatsAppConnectionState {
    return this.connectionState;
  }

  isReady(): boolean {
    return this.connectionState === 'connected' && !this.isWarming;
  }

  getLatestQR(): string | null {
    return this.latestQR;
  }

  getAccountInfo(): { phoneNumber: string; name: string; platform: string } | null {
    if (!this.sock?.user) return null;
    const { id, name } = this.sock.user;
    const phoneNumber = id.split(':')[0] || id.split('@')[0] || id;
    return {
      phoneNumber,
      name: name || 'Unknown',
      platform: 'WhatsApp',
    };
  }

  /**
   * Get the resolved phone number for a LID from our in-memory mapping.
   */
  getPhoneForLid(lid: string): string | null {
    // Try exact LID JID match
    const phone = this.lidToPhoneMap.get(lid);
    if (phone) return phone;
    // Try without @lid suffix
    const lidId = lid.split('@')[0];
    return this.lidToPhoneMap.get(lidId) || null;
  }

  /**
   * Get the full in-memory LID→phone map (for background reconciliation).
   */
  getLidToPhoneMap(): Map<string, string> {
    return this.lidToPhoneMap;
  }

  /**
   * Handle contacts.upsert/update — build in-memory LID→phone mapping
   * and delegate to IdentityService for persistent Contact updates.
   */
  private handleContactsUpsert(contacts: any[]): void {
    let resolved = 0;
    for (const contact of contacts) {
      try {
        const contactId = contact.id || '';
        const lid = contact.lid || contact.lidJid || '';
        const phoneNumber = contact.phoneNumber || '';

        // Case 1: Phone-based contact ID with a LID — map LID → phone
        if (lid && contactId.endsWith('@s.whatsapp.net')) {
          const phone = contactId.split('@')[0];
          if (phone && /^\d{7,15}$/.test(phone)) {
            this.lidToPhoneMap.set(lid, phone);
            this.lidToPhoneMap.set(lid.split('@')[0], phone);
            resolved++;
          }
        }

        // Case 2: LID-based contact with phoneNumber field
        if (contactId.endsWith('@lid') && phoneNumber && /^\d{7,15}$/.test(phoneNumber.replace(/\D/g, ''))) {
          const cleanPhone = phoneNumber.replace(/\D/g, '');
          this.lidToPhoneMap.set(contactId, cleanPhone);
          this.lidToPhoneMap.set(contactId.split('@')[0], cleanPhone);
          resolved++;
        }
      } catch { /* skip individual contact errors */ }
    }

    if (resolved > 0) {
      log.info({ resolved, total: contacts.length, mapSize: this.lidToPhoneMap.size }, 'LID→phone mappings updated from contacts');
    }

    // Delegate to IdentityService for persistent Contact DB updates (async, non-blocking)
    if (this.identityService) {
      this.identityService.handleContactsSync(contacts).catch((err: any) => {
        log.debug({ error: err?.message }, 'Identity service contacts sync failed (non-critical)');
      });
    }
  }

  async reconnect(): Promise<void> {
    log.info('Manual reconnect requested');
    this.reconnectAttempts = 0;

    // Set flag to prevent auto-reconnect from firing during disconnect
    this.isManualDisconnect = true;
    await this.disconnect();
    this.isManualDisconnect = false;

    // Small delay to let Baileys fully clean up
    await new Promise((resolve) => setTimeout(resolve, 1000));
    await this.connect();
  }

  /**
   * Logout — clears saved session credentials so a different device can be linked.
   * After logout, the next connect() will generate a fresh QR code.
   */
  async logout(): Promise<void> {
    log.info('Logging out — clearing session credentials...');

    this.isManualDisconnect = true;

    // Close the socket with a "logged out" signal
    if (this.sock) {
      try {
        await this.sock.logout();
      } catch {
        // If logout() fails, just end the connection
        try { this.sock.end(undefined); } catch { /* ignore */ }
      }
      this.sock = null;
    }

    // Clear session files
    const fs = await import('fs');
    const path = await import('path');
    const sessionPath = path.resolve(this.options.sessionDir);

    if (fs.existsSync(sessionPath)) {
      fs.rmSync(sessionPath, { recursive: true, force: true });
      log.info({ sessionPath }, 'Session files cleared');
    }

    this.isManualDisconnect = false;
    this.latestQR = null;
    this.updateConnectionState('disconnected');
    log.info('Logout complete — ready for new QR scan');
  }

  isWarmingUp(): boolean {
    return this.isWarming;
  }

  async disconnect(): Promise<void> {
    log.info('Disconnecting WhatsApp client...');

    // Prevent auto-reconnect when disconnect is called directly
    this.isManualDisconnect = true;

    if (this.warmupTimerId) {
      clearTimeout(this.warmupTimerId);
    }
    if (this.sock) {
      try {
        this.sock.end(undefined);
      } catch (err) {
        log.warn({ error: err instanceof Error ? err.message : String(err) }, 'Error during disconnect');
      }
      this.sock = null;
    }
    this.updateConnectionState('disconnected');
    this.isManualDisconnect = false;
    log.info('WhatsApp client disconnected');
  }

  /**
   * Send a message with quick-reply buttons (max 3 buttons).
   */
  async sendButtonMessage(
    jid: string,
    body: string,
    buttons: { id: string; text: string }[],
    footer?: string,
  ): Promise<void> {
    if (!this.sock || !this.isReady()) return;

    const buttonRows = buttons.slice(0, 3).map(b => ({
      buttonId: b.id,
      buttonText: { displayText: b.text },
      type: 1 as const,
    }));

    await this.sock.sendMessage(jid, {
      text: body,
      footer: footer || undefined,
      buttons: buttonRows,
      headerType: 1,
    } as any);
  }

  /**
   * Send a list/menu message (up to 10 items per section).
   */
  async sendListMessage(
    jid: string,
    body: string,
    buttonText: string,
    sections: { title: string; rows: { id: string; title: string; description?: string }[] }[],
    footer?: string,
    title?: string,
  ): Promise<void> {
    if (!this.sock || !this.isReady()) return;

    await this.sock.sendMessage(jid, {
      text: body,
      footer: footer || undefined,
      title: title || undefined,
      buttonText,
      sections,
    } as any);
  }
}


