import pino from 'pino';
import { v4 as uuidv4 } from 'uuid';

const isDev = process.env.NODE_ENV !== 'production';

export const logger = pino({
  level: isDev ? 'debug' : 'info',
  transport: isDev
    ? {
        target: 'pino-pretty',
        options: {
          colorize: true,
          translateTime: 'HH:MM:ss',
          ignore: 'pid,hostname',
        },
      }
    : undefined,
  formatters: {
    level(label) {
      return { level: label };
    },
  },
  // Mask phone numbers in production
  redact: isDev ? [] : ['phoneNumber', 'phone', '*.phoneNumber'],
});

/**
 * Create a child logger with a correlation ID for request tracing.
 */
export function createCorrelationLogger(module: string, existingCorrelationId?: string) {
  const correlationId = existingCorrelationId || uuidv4();
  return {
    logger: logger.child({ module, correlationId }),
    correlationId,
  };
}

/**
 * Create a module-specific logger.
 */
export function createModuleLogger(module: string) {
  return logger.child({ module });
}
