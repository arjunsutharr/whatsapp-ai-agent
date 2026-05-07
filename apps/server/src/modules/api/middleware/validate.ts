import type { Request, Response, NextFunction } from 'express';
import { type ZodSchema } from 'zod';

/**
 * Request validation middleware using Zod schemas.
 * Validates body, query, or params based on the target.
 */
export function validate(schema: ZodSchema, target: 'body' | 'query' | 'params' = 'body') {
  return (req: Request, res: Response, next: NextFunction): void => {
    const result = schema.safeParse(req[target]);

    if (!result.success) {
      const errors = result.error.errors.map((e: { path: (string | number)[]; message: string }) => ({
        field: e.path.join('.'),
        message: e.message,
      }));

      res.status(400).json({
        success: false,
        error: 'Validation failed',
        details: errors,
      });
      return;
    }

    // Replace with parsed/coerced values
    (req as any)[`validated${target.charAt(0).toUpperCase() + target.slice(1)}`] = result.data;
    next();
  };
}

/**
 * Wraps an async Express route handler to catch errors.
 * Express 4 does NOT auto-catch async rejections — requests hang forever without this.
 */
export function asyncHandler(fn: (req: Request, res: Response, next: NextFunction) => Promise<void>) {
  return (req: Request, res: Response, next: NextFunction) => {
    fn(req, res, next).catch(next);
  };
}
