/**
 * Centralized Cron Scheduler.
 *
 * All periodic tasks run through this single manager instead of scattered
 * setInterval/setTimeout calls across index.ts. Each task has:
 *
 * - A descriptive name for logging
 * - An optimized schedule based on actual business needs
 * - Error isolation (one failing task doesn't affect others)
 * - Single cleanup on shutdown
 *
 * Schedule rationale:
 * ┌────────────────────────────┬───────────────────┬─────────────────────────────────────────────┐
 * │ Task                       │ Interval          │ Why                                         │
 * ├────────────────────────────┼───────────────────┼─────────────────────────────────────────────┤
 * │ Stale chat reset           │ Every 1 hour      │ Non-urgent; hourly check is sufficient      │
 * │ Rolling reminder scheduler │ Every 15 minutes  │ Needs to catch new bookings promptly        │
 * │ Auto-complete appointments │ Daily at 12:00 AM │ Cleanup stale bookings once per day          │
 * │ Identity reconciliation    │ Every 2 hours     │ Low-priority; LID mappings rarely change     │
 * └────────────────────────────┴───────────────────┴─────────────────────────────────────────────┘
 */

import { createModuleLogger } from './logger.js';

const log = createModuleLogger('cron');

interface CronTask {
  name: string;
  fn: () => Promise<void>;
  intervalMs: number;
  /** If set, first run is delayed by this many ms (e.g., for "run at midnight") */
  initialDelayMs?: number;
  /** Run immediately on startup before starting the interval */
  runOnStartup?: boolean;
}

interface RegisteredTask extends CronTask {
  timerId: NodeJS.Timeout | null;
  running: boolean;
  lastRunAt: Date | null;
  lastError: string | null;
  runCount: number;
}

export class CronScheduler {
  private tasks = new Map<string, RegisteredTask>();
  private started = false;

  /**
   * Register a periodic task. Must be called before start().
   */
  register(task: CronTask): void {
    if (this.tasks.has(task.name)) {
      log.warn({ name: task.name }, 'Cron task already registered — skipping duplicate');
      return;
    }

    this.tasks.set(task.name, {
      ...task,
      timerId: null,
      running: false,
      lastRunAt: null,
      lastError: null,
      runCount: 0,
    });

    log.debug({ name: task.name, intervalMs: task.intervalMs }, 'Cron task registered');
  }

  /**
   * Start all registered cron tasks.
   * Tasks with runOnStartup=true will execute immediately.
   * Tasks with initialDelayMs will wait before starting their interval.
   */
  async start(): Promise<void> {
    if (this.started) {
      log.warn('Cron scheduler already started');
      return;
    }
    this.started = true;

    const startupTasks: Promise<void>[] = [];

    for (const [name, task] of this.tasks) {
      // Run on startup (fire-and-forget, non-blocking)
      if (task.runOnStartup) {
        startupTasks.push(
          this.executeTask(task).catch(() => { /* error already logged */ }),
        );
      }

      // Schedule recurring execution
      if (task.initialDelayMs !== undefined && task.initialDelayMs > 0) {
        // Delayed start: wait initialDelayMs, then run + start interval
        const hours = (task.initialDelayMs / 3600000).toFixed(1);
        log.info({ name, firstRunIn: `${hours}h` }, 'Cron task scheduled (delayed start)');

        task.timerId = setTimeout(() => {
          // Run the first deferred execution
          this.executeTask(task).catch(() => {});
          // Then start the regular interval
          task.timerId = setInterval(() => this.executeTask(task), task.intervalMs);
        }, task.initialDelayMs);
      } else {
        // Normal interval
        task.timerId = setInterval(() => this.executeTask(task), task.intervalMs);
        log.info({ name, intervalMin: Math.round(task.intervalMs / 60000) }, 'Cron task started');
      }
    }

    // Wait for startup tasks to finish (with timeout)
    if (startupTasks.length > 0) {
      await Promise.allSettled(startupTasks);
      log.info({ count: startupTasks.length }, 'Startup cron tasks completed');
    }
  }

  /**
   * Execute a single task with error isolation and guard against overlapping runs.
   */
  private async executeTask(task: RegisteredTask): Promise<void> {
    if (task.running) {
      log.debug({ name: task.name }, 'Cron task still running — skipping overlap');
      return;
    }

    task.running = true;
    const start = Date.now();

    try {
      await task.fn();
      task.lastError = null;
      task.runCount++;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      task.lastError = message;
      log.warn({ name: task.name, error: message }, 'Cron task failed');
    } finally {
      task.running = false;
      task.lastRunAt = new Date();
      const durationMs = Date.now() - start;

      if (durationMs > 5000) {
        log.info({ name: task.name, durationMs }, 'Cron task completed (slow)');
      }
    }
  }

  /**
   * Stop all cron tasks. Called during graceful shutdown.
   */
  stop(): void {
    for (const [name, task] of this.tasks) {
      if (task.timerId) {
        clearInterval(task.timerId);
        clearTimeout(task.timerId);
        task.timerId = null;
      }
      log.debug({ name }, 'Cron task stopped');
    }

    this.started = false;
    log.info({ count: this.tasks.size }, 'All cron tasks stopped');
  }

  /**
   * Get status of all registered tasks (for dashboard/health endpoint).
   */
  getStatus(): Record<string, { intervalMs: number; lastRunAt: Date | null; lastError: string | null; running: boolean; runCount: number }> {
    const status: Record<string, any> = {};
    for (const [name, task] of this.tasks) {
      status[name] = {
        intervalMs: task.intervalMs,
        lastRunAt: task.lastRunAt,
        lastError: task.lastError,
        running: task.running,
        runCount: task.runCount,
      };
    }
    return status;
  }
}
