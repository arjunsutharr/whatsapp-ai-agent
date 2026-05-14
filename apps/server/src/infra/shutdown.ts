import { createModuleLogger } from './logger.js';
import { sendErrorAlert } from './email-alerter.js';

const log = createModuleLogger('shutdown');

type ShutdownHandler = () => Promise<void>;

const handlers: ShutdownHandler[] = [];
let isShuttingDown = false;

/**
 * Register a handler to run during graceful shutdown.
 * Handlers run in order of registration.
 */
export function onShutdown(handler: ShutdownHandler): void {
  handlers.push(handler);
}

/**
 * Initialize graceful shutdown listeners for SIGINT and SIGTERM.
 */
export function initGracefulShutdown(): void {
  const shutdown = async (signal: string) => {
    if (isShuttingDown) return;
    isShuttingDown = true;

    log.info(`Received ${signal} — starting graceful shutdown...`);

    for (const handler of handlers) {
      try {
        await handler();
      } catch (error) {
        log.error({ error }, 'Error during shutdown handler');
      }
    }

    log.info('Graceful shutdown complete. Exiting.');
    process.exit(0);
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('uncaughtException', async (error) => {
    log.fatal({ error }, 'Uncaught exception');

    // Send crash alert email before shutting down
    await sendErrorAlert({
      title: 'Uncaught Exception — Process Crashing',
      error,
      severity: 'critical',
      context: { event: 'uncaughtException', signal: 'uncaughtException' },
    }).catch(() => {});

    shutdown('uncaughtException');
  });
  process.on('unhandledRejection', (reason) => {
    log.fatal({ reason }, 'Unhandled rejection');

    // Send warning email for unhandled rejections (process continues)
    const error = reason instanceof Error ? reason : new Error(String(reason));
    sendErrorAlert({
      title: 'Unhandled Promise Rejection',
      error,
      severity: 'error',
      context: { event: 'unhandledRejection' },
    }).catch(() => {});

    // Don't shutdown — just log, as these may be recoverable
  });
}

