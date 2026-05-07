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

  constructor(options: WhatsAppClientOptions) {
    this.options = options;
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

      log.warn({ statusCode, shouldReconnect }, 'Connection closed');

      this.updateConnectionState('disconnected');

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

  private async reconnectWithBackoff(): Promise<void> {
    this.reconnectAttempts++;
    const delay = Math.min(Math.pow(2, this.reconnectAttempts) * 1000, 30000);

    log.info({ attempt: this.reconnectAttempts, delayMs: delay }, 'Reconnecting...');
    this.updateConnectionState('reconnecting');

    await new Promise((resolve) => setTimeout(resolve, delay));
    await this.connect();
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
    // Baileys JID format: "919876543210:12@s.whatsapp.net"
    const phoneNumber = id.split(':')[0] || id.split('@')[0] || id;
    return {
      phoneNumber,
      name: name || 'Unknown',
      platform: 'WhatsApp',
    };
  }

  async reconnect(): Promise<void> {
    log.info('Manual reconnect requested');
    this.reconnectAttempts = 0;
    await this.disconnect();
    await this.connect();
  }

  isWarmingUp(): boolean {
    return this.isWarming;
  }

  async disconnect(): Promise<void> {
    log.info('Disconnecting WhatsApp client...');
    if (this.warmupTimerId) {
      clearTimeout(this.warmupTimerId);
    }
    if (this.sock) {
      this.sock.end(undefined);
      this.sock = null;
    }
    this.updateConnectionState('disconnected');
    log.info('WhatsApp client disconnected');
  }
}
