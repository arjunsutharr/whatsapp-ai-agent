import type { Request, Response, NextFunction } from 'express';
import { createModuleLogger } from '../../../infra/logger.js';

const log = createModuleLogger('error-handler');

/**
 * Global error handler middleware.
 * Catches all unhandled errors and returns a consistent error response.
 */
export function errorHandler(err: Error, req: Request, res: Response, _next: NextFunction): void {
  log.error({
    error: err.message,
    stack: err.stack,
    method: req.method,
    path: req.path,
  }, 'Unhandled error');

  const statusCode = (err as any).statusCode || 500;
  const message = process.env.NODE_ENV === 'production'
    ? 'Internal server error'
    : err.message;

  res.status(statusCode).json({
    success: false,
    error: message,
  });
}
