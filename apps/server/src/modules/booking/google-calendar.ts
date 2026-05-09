/**
 * Google Calendar Integration — Service Account Auth.
 *
 * Uses a GCP service account (JWT) instead of OAuth2.
 * No user consent flow needed — fully server-to-server.
 *
 * The service account must be granted access to the target calendar
 * (share calendar with the service account email).
 */

import { prisma, CalendarSyncStatus } from '@repo/database';
import { createModuleLogger } from '../../infra/logger.js';
import crypto from 'crypto';

const log = createModuleLogger('booking:gcal');

// ============================
// Service Account JWT Auth
// ============================

interface JWTClaims {
  iss: string;
  scope: string;
  aud: string;
  exp: number;
  iat: number;
}

let _cachedToken: { token: string; expiresAt: number } | null = null;

function base64url(data: string | Buffer): string {
  const buf = typeof data === 'string' ? Buffer.from(data) : data;
  return buf.toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

function getServiceAccountConfig() {
  const email = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
  const privateKey = process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY?.replace(/\\n/g, '\n');
  const calendarId = process.env.GOOGLE_CALENDAR_ID;

  if (!email || !privateKey || !calendarId) {
    return null;
  }

  return { email, privateKey, calendarId };
}

async function getAccessToken(): Promise<string | null> {
  // Return cached token if valid (with 60s buffer)
  if (_cachedToken && _cachedToken.expiresAt > Date.now() + 60_000) {
    return _cachedToken.token;
  }

  const config = getServiceAccountConfig();
  if (!config) return null;

  try {
    const now = Math.floor(Date.now() / 1000);
    const claims: JWTClaims = {
      iss: config.email,
      scope: 'https://www.googleapis.com/auth/calendar',
      aud: 'https://oauth2.googleapis.com/token',
      iat: now,
      exp: now + 3600,
    };

    // Build JWT
    const header = base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
    const payload = base64url(JSON.stringify(claims));
    const signingInput = `${header}.${payload}`;

    const sign = crypto.createSign('RSA-SHA256');
    sign.update(signingInput);
    const signature = base64url(sign.sign(config.privateKey));

    const jwt = `${signingInput}.${signature}`;

    // Exchange JWT for access token
    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion: jwt,
      }),
    });

    const data = await res.json() as any;
    if (!data.access_token) {
      log.error({ error: data.error_description || data.error }, 'JWT token exchange failed');
      return null;
    }

    _cachedToken = {
      token: data.access_token,
      expiresAt: Date.now() + (data.expires_in || 3600) * 1000,
    };

    return data.access_token;
  } catch (err: any) {
    log.error({ error: err.message }, 'Service account auth failed');
    return null;
  }
}

// ============================
// Calendar API Helpers
// ============================

async function gcalFetch(path: string, options: RequestInit = {}): Promise<any> {
  const token = await getAccessToken();
  if (!token) return null;

  const calendarId = process.env.GOOGLE_CALENDAR_ID;
  if (!calendarId) return null;

  const url = path.startsWith('http')
    ? path
    : `https://www.googleapis.com/calendar/v3${path}`;

  const res = await fetch(url, {
    ...options,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...options.headers,
    },
  });

  if (!res.ok) {
    const err = await res.text();
    throw new Error(`GCal API error ${res.status}: ${err}`);
  }

  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

// ============================
// Calendar Operations
// ============================

export async function createCalendarEvent(appointment: {
  id: string;
  shortId?: string | null;
  customerName: string;
  phoneNumber: string;
  startTimeUtc: Date;
  endTimeUtc: Date;
  notes?: string | null;
}): Promise<string | null> {
  const calendarId = process.env.GOOGLE_CALENDAR_ID;
  if (!calendarId) return null;

  try {
    const isLikeLid = appointment.phoneNumber.replace(/\D/g, '').length > 13;
    const displayPhone = isLikeLid ? 'WhatsApp-only (phone pending resolution)' : appointment.phoneNumber;

    const event = await gcalFetch(`/calendars/${encodeURIComponent(calendarId)}/events`, {
      method: 'POST',
      body: JSON.stringify({
        summary: `Appointment: ${appointment.customerName}`,
        description: `Booking ID: ${appointment.shortId || appointment.id}\nPhone: ${displayPhone}${appointment.notes ? '\nNotes: ' + appointment.notes : ''}`,
        start: { dateTime: appointment.startTimeUtc.toISOString() },
        end: { dateTime: appointment.endTimeUtc.toISOString() },
      }),
    });

    if (event?.id) {
      await prisma.appointment.update({
        where: { id: appointment.id },
        data: {
          googleEventId: event.id,
          calendarSyncStatus: CalendarSyncStatus.SYNCED,
        },
      });
      log.info({ appointmentId: appointment.id, eventId: event.id }, 'Calendar event created');
      return event.id;
    }
    return null;
  } catch (err: any) {
    log.warn({ error: err.message, appointmentId: appointment.id }, 'Calendar event creation failed — booking preserved');
    await prisma.appointment.update({
      where: { id: appointment.id },
      data: { calendarSyncStatus: CalendarSyncStatus.FAILED },
    });
    return null;
  }
}

export async function deleteCalendarEvent(googleEventId: string): Promise<boolean> {
  const calendarId = process.env.GOOGLE_CALENDAR_ID;
  if (!calendarId) return false;

  try {
    await gcalFetch(
      `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(googleEventId)}`,
      { method: 'DELETE' },
    );
    return true;
  } catch (err: any) {
    log.warn({ error: err.message }, 'Failed to delete calendar event');
    return false;
  }
}

export async function updateCalendarEvent(
  googleEventId: string,
  data: { startTimeUtc: Date; endTimeUtc: Date; customerName: string; phoneNumber?: string; appointmentId?: string },
): Promise<boolean> {
  const calendarId = process.env.GOOGLE_CALENDAR_ID;
  if (!calendarId) return false;

  try {
    const displayPhone = data.phoneNumber && data.phoneNumber.replace(/\D/g, '').length <= 15
      ? data.phoneNumber
      : 'WhatsApp-only (phone pending resolution)';

    const body: Record<string, any> = {
      summary: `Appointment: ${data.customerName}`,
      start: { dateTime: data.startTimeUtc.toISOString() },
      end: { dateTime: data.endTimeUtc.toISOString() },
    };

    // Include phone in description if available
    if (data.phoneNumber || data.appointmentId) {
      body.description = `Phone: ${displayPhone}${data.appointmentId ? '\nBooking ID: ' + data.appointmentId : ''}`;
    }

    await gcalFetch(
      `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(googleEventId)}`,
      { method: 'PATCH', body: JSON.stringify(body) },
    );
    return true;
  } catch (err: any) {
    log.warn({ error: err.message }, 'Failed to update calendar event');
    return false;
  }
}

export async function getCalendarEvents(
  startUtc: Date,
  endUtc: Date,
): Promise<{ start: Date; end: Date }[]> {
  const calendarId = process.env.GOOGLE_CALENDAR_ID;
  if (!calendarId) return [];

  try {
    const params = new URLSearchParams({
      timeMin: startUtc.toISOString(),
      timeMax: endUtc.toISOString(),
      singleEvents: 'true',
      orderBy: 'startTime',
    });

    const result = await gcalFetch(
      `/calendars/${encodeURIComponent(calendarId)}/events?${params}`,
    );

    if (!result?.items) return [];

    return result.items
      .filter((e: any) => e.start?.dateTime && e.end?.dateTime)
      .map((e: any) => ({
        start: new Date(e.start.dateTime),
        end: new Date(e.end.dateTime),
      }));
  } catch (err: any) {
    log.warn({ error: err.message }, 'Failed to fetch calendar events — proceeding without');
    return [];
  }
}

export async function getCalendarStatus() {
  const config = getServiceAccountConfig();
  const isConfigured = !!config;

  // Quick connectivity check
  let isConnected = false;
  if (isConfigured) {
    try {
      const token = await getAccessToken();
      isConnected = !!token;
    } catch { /* not connected */ }
  }

  return {
    isConnected,
    isConfigured,
    calendarId: process.env.GOOGLE_CALENDAR_ID || null,
    serviceAccountEmail: process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL || null,
  };
}
