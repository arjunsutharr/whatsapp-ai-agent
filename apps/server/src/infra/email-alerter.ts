import nodemailer from 'nodemailer';
import { createModuleLogger } from './logger.js';

const log = createModuleLogger('email-alerter');

// ─── Configuration ───────────────────────────────────────────────

const ALERT_EMAIL = process.env.ERROR_ALERT_EMAIL || 'aiiwii0003@gmail.com';
const SMTP_HOST = process.env.SMTP_HOST || 'smtp.gmail.com';
const SMTP_PORT = parseInt(process.env.SMTP_PORT || '587', 10);
const SMTP_USER = process.env.SMTP_USER || '';
const SMTP_PASS = process.env.SMTP_PASS || '';   // Gmail App Password
const APP_NAME = process.env.APP_NAME || 'WhatsApp AI Agent';

// ─── Rate Limiting (prevent email floods) ────────────────────────

const RATE_LIMIT_WINDOW_MS = 5 * 60 * 1000; // 5 minutes
const MAX_EMAILS_PER_WINDOW = 5;
let emailsSentInWindow = 0;
let windowStart = Date.now();

function isRateLimited(): boolean {
  const now = Date.now();
  if (now - windowStart > RATE_LIMIT_WINDOW_MS) {
    emailsSentInWindow = 0;
    windowStart = now;
  }
  return emailsSentInWindow >= MAX_EMAILS_PER_WINDOW;
}

// ─── Transporter ─────────────────────────────────────────────────

let transporter: nodemailer.Transporter | null = null;

function getTransporter(): nodemailer.Transporter | null {
  if (!SMTP_USER || !SMTP_PASS) {
    return null;
  }

  if (!transporter) {
    transporter = nodemailer.createTransport({
      host: SMTP_HOST,
      port: SMTP_PORT,
      secure: SMTP_PORT === 465,
      auth: {
        user: SMTP_USER,
        pass: SMTP_PASS,
      },
    });
    log.info({ host: SMTP_HOST, port: SMTP_PORT, user: SMTP_USER }, 'Email alerter initialized');
  }

  return transporter;
}

// ─── Public API ──────────────────────────────────────────────────

export type ErrorSeverity = 'critical' | 'error' | 'warning';

interface ErrorAlertOptions {
  /** Short title for the error (used as subject line) */
  title: string;
  /** The error object or message string */
  error: Error | string;
  /** Severity level — 'critical' for crashes, 'error' for unhandled errors */
  severity: ErrorSeverity;
  /** Extra context to include in the email body */
  context?: Record<string, unknown>;
}

/**
 * Send an error alert email. Non-blocking — failures are logged but never thrown.
 */
export async function sendErrorAlert(options: ErrorAlertOptions): Promise<void> {
  const { title, error, severity, context } = options;

  // Skip if SMTP is not configured
  const transport = getTransporter();
  if (!transport) {
    log.debug('Email alerter skipped — SMTP_USER/SMTP_PASS not configured');
    return;
  }

  // Rate-limit to prevent email storms
  if (isRateLimited()) {
    log.warn('Email alert rate-limited — too many alerts in window');
    return;
  }

  const errorMessage = error instanceof Error ? error.message : String(error);
  const errorStack = error instanceof Error ? error.stack : undefined;
  const timestamp = new Date().toISOString();
  const hostname = process.env.HOSTNAME || process.env.FLY_MACHINE_ID || 'unknown';

  const severityEmoji = severity === 'critical' ? '🔴' : severity === 'error' ? '🟠' : '🟡';
  const subject = `${severityEmoji} [${APP_NAME}] ${severity.toUpperCase()}: ${title}`;

  const contextSection = context
    ? Object.entries(context)
        .map(([key, value]) => `  ${key}: ${JSON.stringify(value)}`)
        .join('\n')
    : 'None';

  const textBody = `
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  ${APP_NAME} — Error Alert
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

Severity:  ${severity.toUpperCase()} ${severityEmoji}
Title:     ${title}
Timestamp: ${timestamp}
Host:      ${hostname}
PID:       ${process.pid}
Node:      ${process.version}
Uptime:    ${Math.floor(process.uptime())}s

─── Error ──────────────────────────────────
${errorMessage}

─── Stack Trace ────────────────────────────
${errorStack || 'No stack trace available'}

─── Context ────────────────────────────────
${contextSection}

─── Memory Usage ───────────────────────────
${JSON.stringify(process.memoryUsage(), null, 2)}
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
`;

  const htmlBody = `
<!DOCTYPE html>
<html>
<head><meta charset="utf-8"></head>
<body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, monospace; background: #0d1117; color: #c9d1d9; padding: 24px;">
  <div style="max-width: 640px; margin: 0 auto; background: #161b22; border: 1px solid #30363d; border-radius: 8px; overflow: hidden;">
    
    <!-- Header -->
    <div style="background: ${severity === 'critical' ? '#da3633' : severity === 'error' ? '#d29922' : '#58a6ff'}; padding: 16px 24px;">
      <h1 style="margin: 0; color: #fff; font-size: 18px;">
        ${severityEmoji} ${severity.toUpperCase()}: ${escapeHtml(title)}
      </h1>
    </div>

    <!-- Meta -->
    <div style="padding: 20px 24px; border-bottom: 1px solid #30363d;">
      <table style="width: 100%; font-size: 13px; color: #8b949e;">
        <tr><td style="padding: 4px 0; width: 100px;"><strong>App</strong></td><td>${APP_NAME}</td></tr>
        <tr><td style="padding: 4px 0;"><strong>Time</strong></td><td>${timestamp}</td></tr>
        <tr><td style="padding: 4px 0;"><strong>Host</strong></td><td>${hostname}</td></tr>
        <tr><td style="padding: 4px 0;"><strong>PID</strong></td><td>${process.pid}</td></tr>
        <tr><td style="padding: 4px 0;"><strong>Uptime</strong></td><td>${Math.floor(process.uptime())}s</td></tr>
      </table>
    </div>

    <!-- Error Message -->
    <div style="padding: 20px 24px; border-bottom: 1px solid #30363d;">
      <h3 style="margin: 0 0 8px; color: #f85149; font-size: 14px;">Error Message</h3>
      <pre style="background: #0d1117; padding: 12px; border-radius: 6px; overflow-x: auto; font-size: 13px; color: #f85149; white-space: pre-wrap; word-break: break-all;">${escapeHtml(errorMessage)}</pre>
    </div>

    <!-- Stack Trace -->
    ${errorStack ? `
    <div style="padding: 20px 24px; border-bottom: 1px solid #30363d;">
      <h3 style="margin: 0 0 8px; color: #8b949e; font-size: 14px;">Stack Trace</h3>
      <pre style="background: #0d1117; padding: 12px; border-radius: 6px; overflow-x: auto; font-size: 12px; color: #8b949e; white-space: pre-wrap; word-break: break-all;">${escapeHtml(errorStack)}</pre>
    </div>` : ''}

    <!-- Context -->
    ${context ? `
    <div style="padding: 20px 24px; border-bottom: 1px solid #30363d;">
      <h3 style="margin: 0 0 8px; color: #8b949e; font-size: 14px;">Context</h3>
      <pre style="background: #0d1117; padding: 12px; border-radius: 6px; overflow-x: auto; font-size: 12px; color: #c9d1d9; white-space: pre-wrap;">${escapeHtml(JSON.stringify(context, null, 2))}</pre>
    </div>` : ''}

    <!-- Footer -->
    <div style="padding: 16px 24px; color: #484f58; font-size: 11px; text-align: center;">
      ${APP_NAME} Error Alerter • Node ${process.version}
    </div>
  </div>
</body>
</html>`;

  try {
    await transport.sendMail({
      from: `"${APP_NAME} Alerts" <${SMTP_USER}>`,
      to: ALERT_EMAIL,
      subject,
      text: textBody,
      html: htmlBody,
    });
    emailsSentInWindow++;
    log.info({ severity, title, to: ALERT_EMAIL }, '📧 Error alert email sent');
  } catch (err) {
    log.error(
      { error: err instanceof Error ? err.message : String(err), severity, title },
      '📧 Failed to send error alert email',
    );
  }
}

/**
 * Install global process error handlers that send email alerts.
 * Call this ONCE at startup, before initGracefulShutdown().
 */
export function installErrorEmailHandlers(): void {
  const transport = getTransporter();
  if (!transport) {
    log.info('Error email handlers not installed — SMTP_USER/SMTP_PASS not configured');
    return;
  }

  // Uncaught exceptions (process is about to crash)
  process.on('uncaughtException', (error) => {
    sendErrorAlert({
      title: 'Uncaught Exception — Process Crashing',
      error,
      severity: 'critical',
      context: { event: 'uncaughtException' },
    }).catch(() => {}); // Fire-and-forget, process is dying anyway
  });

  // Unhandled promise rejections
  process.on('unhandledRejection', (reason) => {
    const error = reason instanceof Error ? reason : new Error(String(reason));
    sendErrorAlert({
      title: 'Unhandled Promise Rejection',
      error,
      severity: 'error',
      context: { event: 'unhandledRejection' },
    }).catch(() => {});
  });

  log.info({ alertEmail: ALERT_EMAIL }, '📧 Error email handlers installed');
}

// ─── Helpers ─────────────────────────────────────────────────────

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
