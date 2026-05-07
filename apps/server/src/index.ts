import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import Redis from 'ioredis';
import { prisma, ChatStatus, SenderType } from '@repo/database';
import { GeminiProvider, CircuitBreakerProvider, AIService, PromptComposer, ResponseSanitizer } from '@repo/ai';
import { createModuleLogger } from './infra/logger.js';
import { initGracefulShutdown, onShutdown } from './infra/shutdown.js';
import { ChatMutex } from './infra/mutex.js';
import { WhatsAppClient } from './modules/whatsapp/client.js';
import { MessageDeduplicator } from './modules/whatsapp/deduplicator.js';
import { MessageBatcher } from './modules/whatsapp/message-batcher.js';
import { createMessageHandler } from './modules/whatsapp/handlers.js';
import { createPipeline } from './modules/ai/pipeline.js';
import { KnowledgeRetriever } from './modules/knowledge/retriever.js';
import { SSEManager } from './modules/api/sse/event-emitter.js';
import { setConnectionStatus } from './modules/api/routes/health.routes.js';
import { errorHandler } from './modules/api/middleware/error-handler.js';
import { authMiddleware } from './modules/api/middleware/auth.js';

// Route imports
import authRoutes from './modules/api/routes/auth.routes.js';
import chatRoutes from './modules/api/routes/chat.routes.js';
import settingsRoutes from './modules/api/routes/settings.routes.js';
import dashboardRoutes from './modules/api/routes/dashboard.routes.js';
import healthRoutes from './modules/api/routes/health.routes.js';
import knowledgeRoutes from './modules/api/routes/knowledge.routes.js';
import auditRoutes from './modules/api/routes/audit.routes.js';
import featureFlagRoutes from './modules/api/routes/feature-flags.routes.js';

const log = createModuleLogger('main');
const PORT = parseInt(process.env.SERVER_PORT || '3001', 10);

async function main() {
  log.info('🚀 Starting WhatsApp AI Agent Server...');

  // ===== Initialize Infrastructure =====

  // Redis
  const redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379', {
    maxRetriesPerRequest: 3,
    retryStrategy: (times) => Math.min(times * 500, 5000),
  });

  redis.on('connect', () => {
    log.info('✅ Redis connected');
    setConnectionStatus({ redis: 'connected' });
  });
  redis.on('error', (err) => {
    log.error({ error: err.message }, '❌ Redis error');
    setConnectionStatus({ redis: 'disconnected' });
  });

  // Database health check
  try {
    await prisma.$queryRaw`SELECT 1`;
    log.info('✅ Database connected');
    setConnectionStatus({ database: 'connected' });
  } catch (error) {
    log.fatal({ error }, '❌ Database connection failed');
    process.exit(1);
  }

  // ===== Initialize Services =====

  const geminiApiKey = process.env.GEMINI_API_KEY;
  if (!geminiApiKey) {
    log.fatal('GEMINI_API_KEY not set in environment');
    process.exit(1);
  }

  const sseManager = new SSEManager();

  const geminiProvider = new GeminiProvider(geminiApiKey);
  const circuitBreaker = new CircuitBreakerProvider(geminiProvider, {
    threshold: 5,
    resetMs: 60000,
    onOpen: () => {
      log.error('🔴 Circuit breaker OPEN — AI temporarily disabled');
      sseManager.broadcast('circuit:status', { state: 'OPEN' });
    },
    onClose: () => {
      log.info('🟢 Circuit breaker CLOSED — AI restored');
      sseManager.broadcast('circuit:status', { state: 'CLOSED' });
    },
  });

  const fallbackTemplate = await prisma.fallbackTemplate.findUnique({
    where: { scenario: 'outage' },
  });

  const aiService = new AIService({
    provider: circuitBreaker,
    fallbackMessage: fallbackTemplate?.message || "I'm having trouble right now. Our team will help you shortly.",
    maxRetries: 0, // 0 for free tier (saves quota), increase to 1-2 on paid tier
  });

  const promptComposer = new PromptComposer();
  const sanitizer = new ResponseSanitizer(500);
  const mutex = new ChatMutex(redis);
  const deduplicator = new MessageDeduplicator(redis);
  const cooldowns = new Map<string, number>();

  const dbSettings = await prisma.settings.findUnique({ where: { id: 'default' } });
  const batcher = new MessageBatcher(dbSettings?.batchWindowMs || 4000);

  // ===== Resolve Circular Dependencies with Lazy Refs =====
  // The WhatsApp client needs the message handler, which needs the pipeline,
  // which needs the WhatsApp client. We break this with a mutable ref object.

  const refs = {
    whatsappClient: null as WhatsAppClient | null,
  };

  const processPipeline = createPipeline({
    aiService,
    promptComposer,
    sanitizer,
    mutex,
    knowledgeRetriever: new KnowledgeRetriever(),
    getWhatsAppClient: () => refs.whatsappClient!,
    sseManager,
    cooldowns,
  });

  const messageHandler = createMessageHandler({
    getWhatsAppClient: () => refs.whatsappClient!,
    deduplicator,
    batcher,
    sseManager,
    redis,
    processPipeline,
  });

  const sessionDir = process.env.WHATSAPP_SESSION_DIR || './auth_sessions';
  const whatsappClient = new WhatsAppClient({
    sessionDir,
    onMessage: messageHandler,
    onConnectionChange: (state) => {
      setConnectionStatus({ whatsapp: state, warming: state === 'warming' });
      sseManager.broadcast('connection:status', { whatsapp: state });
    },
    onQR: (qr) => {
      sseManager.broadcast('whatsapp:qr', { qr });
    },
  });

  // Wire up the lazy ref
  refs.whatsappClient = whatsappClient;

  // ===== Initialize Express =====
  const app = express();

  app.use(helmet({ contentSecurityPolicy: false }));
  app.use(cors({ origin: process.env.DASHBOARD_ORIGIN || '*' }));
  app.use(express.json({ limit: '1mb' }));

  // Public routes
  app.use('/', healthRoutes);
  app.use('/api/auth', authRoutes);

  // SSE endpoint
  app.get('/api/events', authMiddleware, (req, res) => {
    sseManager.handleConnection(req, res);
  });

  // Protected routes
  app.use('/api/chats', chatRoutes);
  app.use('/api/settings', settingsRoutes);
  app.use('/api/dashboard', dashboardRoutes);
  app.use('/api/knowledge', knowledgeRoutes);
  app.use('/api/audit-logs', auditRoutes);
  app.use('/api/feature-flags', featureFlagRoutes);

  // Emergency controls
  app.post('/api/emergency/pause', authMiddleware, async (_req, res) => {
    await prisma.settings.update({ where: { id: 'default' }, data: { emergencyPauseAll: true } });
    await prisma.auditLog.create({ data: { action: 'EMERGENCY_PAUSE', performedBy: 'admin' } });
    sseManager.broadcast('connection:status', { emergencyPause: true });
    log.warn('🚨 EMERGENCY PAUSE activated');
    res.json({ success: true, message: 'All AI paused' });
  });

  app.post('/api/emergency/resume', authMiddleware, async (_req, res) => {
    await prisma.settings.update({ where: { id: 'default' }, data: { emergencyPauseAll: false } });
    await prisma.auditLog.create({ data: { action: 'EMERGENCY_RESUME', performedBy: 'admin' } });
    sseManager.broadcast('connection:status', { emergencyPause: false });
    log.info('✅ Emergency pause lifted');
    res.json({ success: true, message: 'AI resumed' });
  });

  // Send manual reply via WhatsApp + store in DB
  app.post('/api/chats/:id/send', authMiddleware, async (req, res) => {
    try {
      const { content } = req.body as { content?: string };
      if (!content) { res.status(400).json({ success: false, error: 'Content required' }); return; }

      const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
      const chat = await prisma.chat.findUnique({ where: { id } });
      if (!chat) { res.status(404).json({ success: false, error: 'Chat not found' }); return; }

      const sock = whatsappClient.getSocket();
      if (!sock || !whatsappClient.isReady()) {
        res.status(503).json({ success: false, error: 'WhatsApp not connected' }); return;
      }

      const jid = chat.remoteJid || `${chat.phoneNumber}@s.whatsapp.net`;
      await sock.sendMessage(jid, { text: content });

      // Store the message in DB
      await prisma.message.create({
        data: { chatId: chat.id, senderType: SenderType.HUMAN, content },
      });

      // Update chat metadata
      await prisma.chat.update({
        where: { id: chat.id },
        data: { lastMessage: content, lastMessageAt: new Date(), lastActivityAt: new Date() },
      });

      // Audit log
      await prisma.auditLog.create({
        data: {
          chatId: chat.id,
          action: 'MANUAL_REPLY',
          details: { contentLength: content.length, sentViaWhatsApp: true },
          performedBy: 'admin',
        },
      });

      res.json({ success: true, message: 'Sent and stored' });
    } catch (err) {
      log.error({ error: err instanceof Error ? err.message : String(err) }, 'Send message failed');
      res.status(500).json({ success: false, error: 'Failed to send message' });
    }
  });

  // WhatsApp control endpoints
  app.get('/api/whatsapp/qr', authMiddleware, (_req, res) => {
    const qr = whatsappClient.getLatestQR();
    const state = whatsappClient.getConnectionState();
    const account = whatsappClient.getAccountInfo();
    res.json({ success: true, data: { qr, state, account } });
  });

  app.post('/api/whatsapp/reconnect', authMiddleware, async (_req, res) => {
    try {
      whatsappClient.reconnect().catch((err) => {
        log.warn({ error: err instanceof Error ? err.message : String(err) }, 'Reconnect failed');
      });
      res.json({ success: true, message: 'Reconnecting...' });
    } catch (err) {
      res.status(500).json({ success: false, error: 'Failed to reconnect' });
    }
  });

  app.post('/api/whatsapp/disconnect', authMiddleware, async (_req, res) => {
    try {
      await whatsappClient.disconnect();
      res.json({ success: true, message: 'Disconnected' });
    } catch (err) {
      res.status(500).json({ success: false, error: 'Failed to disconnect' });
    }
  });

  // Error handler (must be LAST)
  app.use(errorHandler);

  // ===== Start Server =====
  const server = app.listen(PORT, () => {
    log.info(`📡 API server running on port ${PORT}`);
  });

  // ===== Connect WhatsApp (non-blocking) =====
  // Don't await — let the server stay alive even if WhatsApp isn't connected yet.
  // The QR code will print in the terminal for scanning.
  whatsappClient.connect().catch((err) => {
    log.warn(
      { error: err instanceof Error ? err.message : String(err) },
      '⚠️ WhatsApp connection failed — server continues without WhatsApp. Scan QR when ready.',
    );
  });

  // ===== Periodic Tasks =====

  // Stale conversation reset — every hour, reset idle HUMAN_ACTIVE chats back to AI_ACTIVE
  const staleResetInterval = setInterval(async () => {
    try {
      const settings = await prisma.settings.findUnique({ where: { id: 'default' } });
      const staleHours = settings?.staleResetHours || 24;
      const cutoff = new Date(Date.now() - staleHours * 60 * 60 * 1000);

      const staleChats = await prisma.chat.updateMany({
        where: {
          status: ChatStatus.HUMAN_ACTIVE,
          lastActivityAt: { lt: cutoff },
        },
        data: {
          status: ChatStatus.AI_ACTIVE,
          aiDisabledReason: null,
        },
      });

      if (staleChats.count > 0) {
        log.info({ count: staleChats.count, staleHours }, 'Reset stale HUMAN_ACTIVE chats to AI_ACTIVE');
      }
    } catch (err) {
      log.warn({ error: err instanceof Error ? err.message : String(err) }, 'Stale reset task failed');
    }
  }, 60 * 60 * 1000); // Every hour

  // ===== Graceful Shutdown =====
  initGracefulShutdown();
  onShutdown(async () => { log.info('Closing HTTP server...'); server.close(); });
  onShutdown(async () => { log.info('Disconnecting WhatsApp...'); await whatsappClient.disconnect(); });
  onShutdown(async () => { log.info('Cleaning up SSE...'); sseManager.cleanup(); });
  onShutdown(async () => { log.info('Cleaning up batcher...'); batcher.cleanup(); });
  onShutdown(async () => { log.info('Stopping periodic tasks...'); clearInterval(staleResetInterval); });
  onShutdown(async () => { log.info('Closing Redis...'); redis.disconnect(); });
  onShutdown(async () => { log.info('Closing database...'); await prisma.$disconnect(); });

  log.info('🎉 WhatsApp AI Agent Server ready!');
}

main().catch((error) => {
  log.fatal(
    { error: error instanceof Error ? { message: error.message, stack: error.stack } : String(error) },
    'Failed to start server',
  );
  process.exit(1);
});
