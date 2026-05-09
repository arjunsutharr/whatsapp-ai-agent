/**
 * Booking API Routes.
 *
 * All booking logic is delegated to the deterministic scheduling engine.
 * These routes are thin wrappers with validation.
 */

import { Router } from 'express';
import { prisma, AppointmentStatus } from '@repo/database';
import { authMiddleware } from '../middleware/auth.js';
import * as engine from '../../booking/scheduling-engine.js';
import * as gcal from '../../booking/google-calendar.js';
import { getCalendarSyncQueue } from '../../booking/queues.js';
import { scheduleReminders, cancelReminders } from '../../booking/reminder-scheduler.js';
import { getRedis } from '../../../infra/service-registry.js';
import { createModuleLogger } from '../../../infra/logger.js';
import { parseDateInTz, addDaysInTz, getBusinessTimezone } from '../../../infra/date-utils.js';

const log = createModuleLogger('api:booking');
const router = Router();

// All routes require auth
router.use(authMiddleware);

// ============================
// Slots
// ============================

router.get('/slots', async (req, res) => {
  try {
    const { date, timezone } = req.query as { date?: string; timezone?: string };
    const tz = timezone || await getBusinessTimezone();
    if (!date) {
      res.status(400).json({ success: false, error: 'date query param required (YYYY-MM-DD)' });
      return;
    }

    const parsedDate = parseDateInTz(date, tz);
    if (isNaN(parsedDate.getTime())) {
      res.status(400).json({ success: false, error: 'Invalid date format' });
      return;
    }

    // Fetch Google Calendar events for conflict checking (best-effort)
    let googleEvents: { start: Date; end: Date }[] = [];
    try {
      const dayEnd = addDaysInTz(parsedDate, 1, tz);
      googleEvents = await gcal.getCalendarEvents(parsedDate, dayEnd);
    } catch { /* proceed without */ }

    const slots = await engine.getAvailableSlots(parsedDate, tz, googleEvents);
    res.json({ success: true, data: slots });
  } catch (err: any) {
    log.error({ error: err.message }, 'Get slots failed');
    res.status(500).json({ success: false, error: 'Failed to get slots' });
  }
});

// ============================
// Appointments CRUD
// ============================

router.get('/appointments', async (req, res) => {
  try {
    const { from, to, status, page = '1', limit = '20' } = req.query as Record<string, string>;
    const skip = (parseInt(page) - 1) * parseInt(limit);

    const where: any = {};
    if (from) where.startTimeUtc = { ...where.startTimeUtc, gte: new Date(from) };
    if (to) where.startTimeUtc = { ...where.startTimeUtc, lte: new Date(to) };
    if (status) where.status = status;

    const [appointments, total] = await Promise.all([
      prisma.appointment.findMany({
        where,
        include: { reminders: true },
        orderBy: { startTimeUtc: 'asc' },
        skip,
        take: parseInt(limit),
      }),
      prisma.appointment.count({ where }),
    ]);

    res.json({ success: true, data: appointments, total });
  } catch (err: any) {
    log.error({ error: err.message }, 'Get appointments failed');
    res.status(500).json({ success: false, error: 'Failed to get appointments' });
  }
});

router.get('/appointments/:id', async (req, res) => {
  try {
    const appointment = await engine.getAppointmentById(req.params.id);
    if (!appointment) {
      res.status(404).json({ success: false, error: 'Not found' });
      return;
    }
    res.json({ success: true, data: appointment });
  } catch (err: any) {
    res.status(500).json({ success: false, error: 'Failed to get appointment' });
  }
});

router.post('/appointments', async (req, res) => {
  try {
    const { customerName, phoneNumber, startTimeUtc, endTimeUtc, timezone, notes, createdBy } = req.body;

    if (!customerName || !phoneNumber || !startTimeUtc || !endTimeUtc) {
      res.status(400).json({ success: false, error: 'customerName, phoneNumber, startTimeUtc, endTimeUtc required' });
      return;
    }

    const redis = getRedis();
    if (!redis) {
      res.status(503).json({ success: false, error: 'Service unavailable' });
      return;
    }

    const result = await engine.createAppointment({
      customerName,
      phoneNumber: phoneNumber.replace(/\D/g, ''),
      startTimeUtc: new Date(startTimeUtc),
      endTimeUtc: new Date(endTimeUtc),
      timezone: timezone || await getBusinessTimezone(),
      notes,
      createdBy: createdBy || 'admin',
    }, redis);

    if (!result.success) {
      res.status(409).json({ success: false, error: result.error });
      return;
    }

    // Async: schedule calendar sync + reminders
    try {
      const calendarQueue = getCalendarSyncQueue();
      await calendarQueue.add('sync', {
        action: 'CREATE',
        appointmentId: result.appointment.id,
      });
    } catch { /* non-critical */ }

    try {
      await scheduleReminders(result.appointment.id);
    } catch { /* non-critical */ }

    res.status(201).json({ success: true, data: result.appointment });
  } catch (err: any) {
    log.error({ error: err.message }, 'Create appointment failed');
    res.status(500).json({ success: false, error: 'Failed to create appointment' });
  }
});

router.patch('/appointments/:id', async (req, res) => {
  try {
    const { status } = req.body;
    if (!status || !Object.values(AppointmentStatus).includes(status)) {
      res.status(400).json({ success: false, error: 'Valid status required' });
      return;
    }

    if (status === AppointmentStatus.CANCELLED) {
      const result = await engine.cancelAppointment(req.params.id, 'admin');
      if (!result.success) {
        res.status(400).json(result);
        return;
      }

      // Cancel reminders and calendar event
      await cancelReminders(req.params.id);
      const appointment = await engine.getAppointmentById(req.params.id);
      if (appointment?.googleEventId) {
        try {
          const calendarQueue = getCalendarSyncQueue();
          await calendarQueue.add('sync', {
            action: 'DELETE',
            googleEventId: appointment.googleEventId,
          });
        } catch { /* non-critical */ }
      }

      res.json({ success: true });
      return;
    }

    const result = await engine.updateAppointmentStatus(req.params.id, status);
    res.json(result);
  } catch (err: any) {
    res.status(500).json({ success: false, error: 'Failed to update appointment' });
  }
});

router.post('/appointments/:id/reschedule', async (req, res) => {
  try {
    const { newStartTimeUtc, newEndTimeUtc } = req.body;
    if (!newStartTimeUtc || !newEndTimeUtc) {
      res.status(400).json({ success: false, error: 'newStartTimeUtc and newEndTimeUtc required' });
      return;
    }

    const redis = getRedis();
    if (!redis) {
      res.status(503).json({ success: false, error: 'Service unavailable' });
      return;
    }

    const result = await engine.rescheduleAppointment(
      req.params.id,
      new Date(newStartTimeUtc),
      new Date(newEndTimeUtc),
      redis,
    );

    if (!result.success) {
      res.status(409).json(result);
      return;
    }

    // Schedule new reminders and calendar sync
    try {
      await scheduleReminders(result.appointment.id);
      const calendarQueue = getCalendarSyncQueue();
      if (result.appointment.googleEventId) {
        await calendarQueue.add('sync', {
          action: 'UPDATE',
          appointmentId: result.appointment.id,
          googleEventId: result.appointment.googleEventId,
          data: {
            startTimeUtc: new Date(newStartTimeUtc),
            endTimeUtc: new Date(newEndTimeUtc),
            customerName: result.appointment.customerName,
          },
        });
      } else {
        await calendarQueue.add('sync', { action: 'CREATE', appointmentId: result.appointment.id });
      }
    } catch { /* non-critical */ }

    res.json({ success: true, data: result.appointment });
  } catch (err: any) {
    res.status(500).json({ success: false, error: 'Failed to reschedule' });
  }
});

// ============================
// Availability Rules
// ============================

router.get('/availability', async (_req, res) => {
  try {
    const rules = await prisma.availabilityRule.findMany({
      orderBy: [{ weekday: 'asc' }, { startTime: 'asc' }],
    });
    const exceptionDays = await prisma.exceptionDay.findMany({
      orderBy: { date: 'asc' },
    });
    res.json({ success: true, data: { rules, exceptionDays } });
  } catch (err: any) {
    res.status(500).json({ success: false, error: 'Failed to get availability' });
  }
});

router.put('/availability', async (req, res) => {
  try {
    const { rules } = req.body as { rules: any[] };
    if (!rules || !Array.isArray(rules)) {
      res.status(400).json({ success: false, error: 'rules array required' });
      return;
    }

    // Upsert each rule
    for (const rule of rules) {
      if (rule.id) {
        await prisma.availabilityRule.update({
          where: { id: rule.id },
          data: {
            weekday: rule.weekday,
            startTime: rule.startTime,
            endTime: rule.endTime,
            slotDurationMinutes: rule.slotDurationMinutes,
            bufferMinutes: rule.bufferMinutes || 0,
            isEnabled: rule.isEnabled,
            label: rule.label,
            timezone: rule.timezone || await getBusinessTimezone(),
          },
        });
      } else {
        await prisma.availabilityRule.create({
          data: {
            weekday: rule.weekday,
            startTime: rule.startTime,
            endTime: rule.endTime,
            slotDurationMinutes: rule.slotDurationMinutes || 30,
            bufferMinutes: rule.bufferMinutes || 0,
            isEnabled: rule.isEnabled ?? true,
            label: rule.label,
            timezone: rule.timezone || await getBusinessTimezone(),
          },
        });
      }
    }

    await prisma.auditLog.create({
      data: {
        action: 'AVAILABILITY_UPDATED',
        details: { rulesCount: rules.length },
        performedBy: 'admin',
      },
    });

    const updated = await prisma.availabilityRule.findMany({
      orderBy: [{ weekday: 'asc' }, { startTime: 'asc' }],
    });
    res.json({ success: true, data: updated });
  } catch (err: any) {
    log.error({ error: err.message }, 'Update availability failed');
    res.status(500).json({ success: false, error: 'Failed to update availability' });
  }
});

router.delete('/availability/:id', async (req, res) => {
  try {
    await prisma.availabilityRule.delete({ where: { id: req.params.id } });
    res.json({ success: true });
  } catch {
    res.status(404).json({ success: false, error: 'Rule not found' });
  }
});

// ============================
// Exception Days
// ============================

router.post('/exception-days', async (req, res) => {
  try {
    const { date, isAvailable, startTime, endTime, slotDurationMinutes, bufferMinutes, reason } = req.body;
    const exceptionDay = await prisma.exceptionDay.upsert({
      where: { date: new Date(date) },
      update: { isAvailable, startTime, endTime, slotDurationMinutes, bufferMinutes, reason },
      create: { date: new Date(date), isAvailable, startTime, endTime, slotDurationMinutes, bufferMinutes, reason },
    });
    res.status(201).json({ success: true, data: exceptionDay });
  } catch (err: any) {
    res.status(500).json({ success: false, error: 'Failed to create exception day' });
  }
});

router.delete('/exception-days/:id', async (req, res) => {
  try {
    await prisma.exceptionDay.delete({ where: { id: req.params.id } });
    res.json({ success: true });
  } catch {
    res.status(404).json({ success: false, error: 'Not found' });
  }
});

// ============================
// Blocked Slots
// ============================

router.get('/blocked-slots', async (_req, res) => {
  try {
    const slots = await prisma.blockedSlot.findMany({
      orderBy: { startTimeUtc: 'asc' },
    });
    res.json({ success: true, data: slots });
  } catch {
    res.status(500).json({ success: false, error: 'Failed to get blocked slots' });
  }
});

router.post('/blocked-slots', async (req, res) => {
  try {
    const { startTimeUtc, endTimeUtc, reason } = req.body;
    if (!startTimeUtc || !endTimeUtc) {
      res.status(400).json({ success: false, error: 'startTimeUtc and endTimeUtc required' });
      return;
    }
    const result = await engine.blockSlot(new Date(startTimeUtc), new Date(endTimeUtc), reason);
    res.status(201).json({ success: true, data: result.blockedSlot });
  } catch (err: any) {
    res.status(500).json({ success: false, error: 'Failed to block slot' });
  }
});

router.delete('/blocked-slots/:id', async (req, res) => {
  try {
    await engine.unblockSlot(req.params.id);
    res.json({ success: true });
  } catch {
    res.status(404).json({ success: false, error: 'Not found' });
  }
});

// ============================
// Google Calendar (Service Account — no OAuth flow)
// ============================

router.get('/calendar/status', async (_req, res) => {
  const status = await gcal.getCalendarStatus();
  res.json({ success: true, data: status });
});

// ============================
// Booking Settings
// ============================

router.get('/settings', async (_req, res) => {
  try {
    let settings = await prisma.bookingSettings.findUnique({ where: { id: 'default' } });
    if (!settings) {
      settings = await prisma.bookingSettings.create({ data: { id: 'default' } });
    }
    res.json({ success: true, data: settings });
  } catch {
    res.status(500).json({ success: false, error: 'Failed to get booking settings' });
  }
});

router.put('/settings', async (req, res) => {
  try {
    const settings = await prisma.bookingSettings.upsert({
      where: { id: 'default' },
      update: req.body,
      create: { id: 'default', ...req.body },
    });
    res.json({ success: true, data: settings });
  } catch {
    res.status(500).json({ success: false, error: 'Failed to update booking settings' });
  }
});

// ============================
// Metrics
// ============================

router.get('/metrics', async (_req, res) => {
  try {
    const metrics = await engine.getBookingMetrics();
    res.json({ success: true, data: metrics });
  } catch {
    res.status(500).json({ success: false, error: 'Failed to get metrics' });
  }
});

export default router;
