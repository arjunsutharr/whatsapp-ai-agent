import type { Request, Response, NextFunction } from 'express';
import { createModuleLogger } from '../../../infra/logger.js';
import { sendErrorAlert } from '../../../infra/email-alerter.js';

const log = createModuleLogger('error-handler');

/**
 * Global error handler middleware.
 * Catches all unhandled errors and returns a consistent error response.
 * Sends an email alert for server errors (5xx).
 */
export function errorHandler(err: Error, req: Request, res: Response, _next: NextFunction): void {
  log.error({
    error: err.message,
    stack: err.stack,
    method: req.method,
    path: req.path,
  }, 'Unhandled error');

  const statusCode = (err as any).statusCode || 500;

  // Send email alert for server errors (5xx)
  if (statusCode >= 500) {
    sendErrorAlert({
      title: `API Error: ${req.method} ${req.path}`,
      error: err,
      severity: 'error',
      context: {
        method: req.method,
        path: req.path,
        statusCode,
        query: req.query,
        ip: req.ip,
      },
    }).catch(() => {}); // Non-blocking
  }

  const message = process.env.NODE_ENV === 'production'
    ? 'Internal server error'
    : err.message;

  res.status(statusCode).json({
    success: false,
    error: message,
  });
}

