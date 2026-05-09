/**
 * IdentityService — Centralized identity resolution for WhatsApp contacts.
 *
 * Responsibilities:
 * - Normalize and classify WhatsApp JIDs (LID vs phone-based)
 * - Upsert Contact records from incoming messages
 * - Resolve phone numbers from multiple sources
 * - Track resolution confidence (VERIFIED/RESOLVED/INFERRED/UNRESOLVED)
 * - Background reconciliation for unresolved contacts
 * - Audit logging for identity changes
 *
 * Design principles:
 * - LID/identity is the permanent primary key, phone is optional enrichment
 * - Graceful degradation: everything works even without a resolved phone
 * - No aggressive auto-merging — separate Chats can share a Contact safely
 * - WhatsApp push names are display-only, never used for identity logic
 */

import { prisma } from '@repo/database';
import { createModuleLogger } from '../../infra/logger.js';

const log = createModuleLogger('identity');

// ============================
// Types
// ============================

export type IdentityType = 'LID' | 'PHONE_JID' | 'UNKNOWN';
export type PhoneConfidence = 'VERIFIED' | 'RESOLVED' | 'INFERRED' | 'UNRESOLVED';
export type ResolutionSource = 'contacts_upsert' | 'remote_jid_alt' | 'signal_repo' | 'manual' | 'jid_extract';

export interface ContactInfo {
  id: string;
  whatsappIdentity: string;
  identityType: IdentityType;
  phoneNumber: string | null;
  phoneConfidence: PhoneConfidence;
  whatsappUsername: string | null;
  primaryJid: string | null;
}

export interface ResolvedIdentity {
  contact: ContactInfo;
  displayPhone: string;    // Human-friendly phone or fallback label
  routingJid: string;      // JID to use for sending messages
}

// ============================
// JID Utilities
// ============================

/** Classify a WhatsApp JID into identity type */
export function classifyJid(jid: string): { identity: string; type: IdentityType } {
  if (jid.endsWith('@lid')) {
    return { identity: jid.split('@')[0], type: 'LID' };
  }
  if (jid.endsWith('@s.whatsapp.net')) {
    const num = jid.split('@')[0];
    if (/^\d{7,15}$/.test(num)) {
      return { identity: num, type: 'PHONE_JID' };
    }
  }
  return { identity: jid.split('@')[0], type: 'UNKNOWN' };
}

/** Check if a string looks like a real phone number */
function isValidPhone(phone: string | null | undefined): boolean {
  if (!phone) return false;
  const cleaned = phone.replace(/\D/g, '');
  return /^\d{7,15}$/.test(cleaned) && cleaned.length <= 15;
}

/** Format a phone number for display (human-friendly) */
function formatDisplayPhone(contact: {
  phoneNumber: string | null;
  phoneConfidence: string;
  whatsappIdentity: string;
}): string {
  if (contact.phoneNumber && contact.phoneConfidence !== 'UNRESOLVED') {
    return contact.phoneNumber;
  }
  return 'WhatsApp-only (phone pending)';
}

// ============================
// Identity Service
// ============================

export class IdentityService {

  /**
   * Upsert a Contact from an incoming message.
   * Called on every incoming message to keep identity data fresh.
   *
   * Returns the Contact record (created or updated).
   */
  async upsertFromMessage(params: {
    remoteJid: string;
    pushName: string | null;
    remoteJidAlt: string | null;
  }): Promise<ContactInfo> {
    const { remoteJid, pushName, remoteJidAlt } = params;
    const { identity, type } = classifyJid(remoteJid);

    // Upsert Contact — create if new, update lastSeenJid if existing
    const contact = await prisma.contact.upsert({
      where: { whatsappIdentity: identity },
      update: {
        lastSeenJid: remoteJid,
        identityType: type,
        ...(pushName ? { whatsappUsername: pushName } : {}),
      },
      create: {
        whatsappIdentity: identity,
        identityType: type,
        primaryJid: remoteJid,
        lastSeenJid: remoteJid,
        whatsappUsername: pushName,
        // If this is a phone-based JID, we already have the phone number
        ...(type === 'PHONE_JID' ? {
          phoneNumber: identity,
          phoneConfidence: 'VERIFIED',
          phoneResolvedAt: new Date(),
          phoneResolutionSource: 'jid_extract',
        } : {}),
      },
    });

    // Try to resolve phone from remoteJidAlt if we don't have one yet
    if (!contact.phoneNumber && remoteJidAlt) {
      const altPhone = remoteJidAlt.split('@')[0];
      if (isValidPhone(altPhone)) {
        await this.updatePhoneNumber(contact.id, altPhone, 'RESOLVED', 'remote_jid_alt');
        contact.phoneNumber = altPhone;
        contact.phoneConfidence = 'RESOLVED';
      }
    }

    return {
      id: contact.id,
      whatsappIdentity: contact.whatsappIdentity,
      identityType: contact.identityType as IdentityType,
      phoneNumber: contact.phoneNumber,
      phoneConfidence: contact.phoneConfidence as PhoneConfidence,
      whatsappUsername: contact.whatsappUsername,
      primaryJid: contact.primaryJid,
    };
  }

  /**
   * Resolve full identity for a Contact — used before creating bookings,
   * sending admin notifications, or updating calendar events.
   */
  async resolveIdentity(contactId: string): Promise<ResolvedIdentity | null> {
    const contact = await prisma.contact.findUnique({ where: { id: contactId } });
    if (!contact) return null;

    return {
      contact: {
        id: contact.id,
        whatsappIdentity: contact.whatsappIdentity,
        identityType: contact.identityType as IdentityType,
        phoneNumber: contact.phoneNumber,
        phoneConfidence: contact.phoneConfidence as PhoneConfidence,
        whatsappUsername: contact.whatsappUsername,
        primaryJid: contact.primaryJid,
      },
      displayPhone: formatDisplayPhone(contact),
      routingJid: contact.primaryJid || `${contact.whatsappIdentity}@lid`,
    };
  }

  /**
   * Update phone number on a Contact with confidence tracking.
   * Only upgrades confidence — never downgrades a VERIFIED to RESOLVED.
   */
  async updatePhoneNumber(
    contactId: string,
    phone: string,
    confidence: PhoneConfidence,
    source: ResolutionSource,
  ): Promise<void> {
    const existing = await prisma.contact.findUnique({ where: { id: contactId } });
    if (!existing) return;

    // Don't downgrade confidence
    const confidenceRank: Record<string, number> = {
      'UNRESOLVED': 0, 'INFERRED': 1, 'RESOLVED': 2, 'VERIFIED': 3,
    };
    if (confidenceRank[existing.phoneConfidence] >= confidenceRank[confidence]) {
      // Already have equal or better confidence — skip unless phone differs
      if (existing.phoneNumber === phone) return;
      // Phone changed with same or lower confidence — log but skip
      if (confidenceRank[existing.phoneConfidence] > confidenceRank[confidence]) {
        log.warn({ contactId, existingPhone: existing.phoneNumber, newPhone: phone, confidence }, 'Phone update skipped — lower confidence');
        return;
      }
    }

    await prisma.contact.update({
      where: { id: contactId },
      data: {
        phoneNumber: phone,
        phoneConfidence: confidence,
        phoneResolvedAt: new Date(),
        phoneResolutionSource: source,
      },
    });

    // Audit log
    await prisma.auditLog.create({
      data: {
        action: 'IDENTITY_PHONE_RESOLVED',
        details: {
          contactId,
          phone,
          confidence,
          source,
          previousPhone: existing.phoneNumber,
          previousConfidence: existing.phoneConfidence,
        },
        performedBy: 'system',
      },
    });

    log.info({ contactId, phone: phone.slice(0, 4) + '****', confidence, source }, 'Phone number resolved');

    // Update calendar events for any existing appointments with this Contact
    // (replaces "WhatsApp-only (phone pending)" with the real phone number)
    try {
      const appointments = await prisma.appointment.findMany({
        where: { contactId, googleEventId: { not: null } },
        select: { id: true, googleEventId: true, customerName: true, startTimeUtc: true, endTimeUtc: true },
      });
      if (appointments.length > 0) {
        const { getCalendarSyncQueue } = await import('../booking/queues.js');
        const calendarQueue = getCalendarSyncQueue();
        for (const apt of appointments) {
          await calendarQueue.add('sync', {
            action: 'UPDATE',
            appointmentId: apt.id,
            googleEventId: apt.googleEventId,
            data: {
              customerName: apt.customerName,
              startTimeUtc: apt.startTimeUtc,
              endTimeUtc: apt.endTimeUtc,
              // Calendar update handler will re-read the appointment phone
            },
          });
        }
        log.info({ contactId, appointmentCount: appointments.length }, 'Queued calendar updates after phone resolution');
      }
    } catch {
      // Non-critical — calendar update is best-effort
    }
  }

  /**
   * Bulk update from contacts.upsert event (WhatsApp contact sync).
   * Called by WhatsAppClient when Baileys fires contacts.upsert/update.
   */
  async handleContactsSync(contacts: Array<{
    id: string;
    lid?: string;
    lidJid?: string;
    phoneNumber?: string;
    notify?: string;
  }>): Promise<number> {
    let resolved = 0;

    for (const contact of contacts) {
      try {
        const contactId = contact.id || '';
        const lid = contact.lid || contact.lidJid || '';
        const phoneNumber = contact.phoneNumber || '';

        // Case 1: Phone-based contact ID with a LID — map LID → phone
        if (lid && contactId.endsWith('@s.whatsapp.net')) {
          const phone = contactId.split('@')[0];
          if (isValidPhone(phone)) {
            const lidIdentity = lid.split('@')[0];
            const existing = await prisma.contact.findUnique({
              where: { whatsappIdentity: lidIdentity },
            });
            if (existing) {
              await this.updatePhoneNumber(existing.id, phone, 'RESOLVED', 'contacts_upsert');
              resolved++;
            }
          }
        }

        // Case 2: LID-based contact with phoneNumber field
        if (contactId.endsWith('@lid') && isValidPhone(phoneNumber)) {
          const cleanPhone = phoneNumber.replace(/\D/g, '');
          const lidIdentity = contactId.split('@')[0];
          const existing = await prisma.contact.findUnique({
            where: { whatsappIdentity: lidIdentity },
          });
          if (existing) {
            await this.updatePhoneNumber(existing.id, cleanPhone, 'RESOLVED', 'contacts_upsert');
            resolved++;
          }
        }
      } catch (err) {
        log.debug({ error: err instanceof Error ? err.message : String(err) }, 'Contact sync error (non-critical)');
      }
    }

    if (resolved > 0) {
      log.info({ resolved, total: contacts.length }, 'Contacts synced — phone numbers resolved');
    }

    return resolved;
  }

  /**
   * Link a Chat record to its Contact.
   */
  async linkChatToContact(chatId: string, contactId: string): Promise<void> {
    await prisma.chat.update({
      where: { id: chatId },
      data: { contactId },
    });
  }

  /**
   * Get the best phone number for a Contact.
   * Returns the resolved phone, or the whatsappIdentity as fallback.
   */
  async getBestPhone(contactId: string): Promise<string> {
    const contact = await prisma.contact.findUnique({ where: { id: contactId } });
    if (!contact) return 'unknown';

    if (contact.phoneNumber && contact.phoneConfidence !== 'UNRESOLVED') {
      return contact.phoneNumber;
    }
    return contact.whatsappIdentity;
  }

  /**
   * Get human-friendly display string for a Contact's phone.
   * Used in admin notifications and calendar events.
   */
  async getDisplayPhone(contactId: string): Promise<string> {
    const contact = await prisma.contact.findUnique({ where: { id: contactId } });
    if (!contact) return 'Unknown';
    return formatDisplayPhone(contact);
  }

  /**
   * Background reconciliation — re-attempt phone resolution for unresolved contacts.
   * Called periodically (e.g. every hour).
   */
  async reconcileUnresolved(lidToPhoneMap: Map<string, string>): Promise<number> {
    const unresolved = await prisma.contact.findMany({
      where: { phoneConfidence: 'UNRESOLVED' },
      take: 50,
    });

    let resolved = 0;
    for (const contact of unresolved) {
      // Check in-memory map
      const phone = lidToPhoneMap.get(contact.whatsappIdentity)
        || lidToPhoneMap.get(contact.primaryJid || '');

      if (phone && isValidPhone(phone)) {
        await this.updatePhoneNumber(contact.id, phone, 'INFERRED', 'signal_repo');
        resolved++;
      }

      // Update sync timestamp regardless
      await prisma.contact.update({
        where: { id: contact.id },
        data: { lastIdentitySyncAt: new Date() },
      });
    }

    if (resolved > 0) {
      log.info({ resolved, total: unresolved.length }, 'Background reconciliation complete');
    }
    return resolved;
  }
}
