import type { proto } from '@whiskeysockets/baileys';
import { IGNORED_JIDS } from '@repo/shared';
import { createModuleLogger } from '../../infra/logger.js';

const log = createModuleLogger('whatsapp:validator');

export interface ValidatedMessage {
  remoteJid: string;
  remoteJidAlt: string | null; // Alternate JID (PN when primary is LID)
  phoneNumber: string;
  messageId: string;
  text: string;
  fromMe: boolean;
  timestamp: number;
  hasAttachment: boolean;
  attachmentType: string | null;
  messageType: string;
  pushName: string | null; // WhatsApp contact/push name
}

/**
 * Validates and extracts relevant data from raw Baileys messages.
 * Filters out: status updates, newsletters, groups, unsupported types.
 */
export function validateMessage(
  msg: proto.IWebMessageInfo,
): ValidatedMessage | null {
  const key = msg.key;

  // Must have a remote JID
  if (!key?.remoteJid) {
    return null;
  }

  const remoteJid = key.remoteJid;

  // Skip status broadcasts
  for (const ignored of IGNORED_JIDS) {
    if (remoteJid.includes(ignored)) {
      log.debug({ remoteJid }, 'Skipping ignored JID');
      return null;
    }
  }

  // Skip group messages (JIDs ending in @g.us)
  if (remoteJid.endsWith('@g.us')) {
    log.debug({ remoteJid }, 'Skipping group message');
    return null;
  }

  // Skip community/newsletter messages
  if (remoteJid.endsWith('@newsletter')) {
    log.debug({ remoteJid }, 'Skipping newsletter message');
    return null;
  }

  // Must have a message body
  if (!msg.message) {
    return null;
  }

  const message = msg.message;

  // Skip protocol messages (reactions, receipts, etc.)
  if (
    message.protocolMessage ||
    message.reactionMessage ||
    message.pollCreationMessage ||
    message.pollUpdateMessage ||
    message.stickerMessage // Stickers are non-textual
  ) {
    log.debug({ remoteJid, type: 'protocol/reaction/poll/sticker' }, 'Skipping non-text message type');
    return null;
  }

  // Extract text content
  let text = '';
  let hasAttachment = false;
  let attachmentType: string | null = null;
  let messageType = 'TEXT';

  if (message.conversation) {
    text = message.conversation;
  } else if (message.extendedTextMessage?.text) {
    text = message.extendedTextMessage.text;
  } else if (message.imageMessage) {
    text = message.imageMessage.caption || '';
    hasAttachment = true;
    attachmentType = message.imageMessage.mimetype || 'image/jpeg';
    messageType = 'IMAGE';
  } else if (message.videoMessage) {
    text = message.videoMessage.caption || '';
    hasAttachment = true;
    attachmentType = message.videoMessage.mimetype || 'video/mp4';
    messageType = 'VIDEO';
  } else if (message.audioMessage) {
    text = '';
    hasAttachment = true;
    attachmentType = message.audioMessage.mimetype || 'audio/ogg';
    messageType = 'AUDIO';
  } else if (message.documentMessage) {
    text = message.documentMessage.caption || message.documentMessage.fileName || '';
    hasAttachment = true;
    attachmentType = message.documentMessage.mimetype || 'application/octet-stream';
    messageType = 'DOCUMENT';
  } else if (message.locationMessage) {
    text = `📍 Location: ${message.locationMessage.degreesLatitude}, ${message.locationMessage.degreesLongitude}`;
    messageType = 'LOCATION';
  } else if (message.contactMessage) {
    text = `👤 Contact: ${message.contactMessage.displayName || 'Unknown'}`;
    messageType = 'CONTACT';
  } else if (message.buttonsResponseMessage) {
    text = message.buttonsResponseMessage.selectedButtonId || message.buttonsResponseMessage.selectedDisplayText || '';
    messageType = 'BUTTON_RESPONSE';
  } else if (message.listResponseMessage) {
    text = message.listResponseMessage.singleSelectReply?.selectedRowId || message.listResponseMessage.title || '';
    messageType = 'LIST_RESPONSE';
  } else if (message.templateButtonReplyMessage) {
    text = (message.templateButtonReplyMessage as any).selectedId || (message.templateButtonReplyMessage as any).selectedDisplayText || '';
    messageType = 'BUTTON_RESPONSE';
  } else if (message.interactiveResponseMessage) {
    try {
      const body = (message.interactiveResponseMessage as any).nativeFlowResponseMessage?.paramsJson;
      if (body) {
        const parsed = JSON.parse(body);
        text = parsed.id || parsed.flow_token || JSON.stringify(parsed);
      } else {
        text = '';
      }
    } catch {
      text = '';
    }
    messageType = 'INTERACTIVE_RESPONSE';
  } else {
    // Unsupported message type
    log.debug({ remoteJid }, 'Skipping unsupported message type');
    return null;
  }

  // For non-attachment messages, must have some text content
  if (!hasAttachment && !text.trim()) {
    return null;
  }

  // Extract phone number from JID
  const phoneNumber = remoteJid.split('@')[0];

  // Extract alternate JID (Baileys provides remoteJidAlt when primary is LID)
  const remoteJidAlt = (key as any).remoteJidAlt || null;

  // Cap message length to prevent token cost amplification attacks
  const MAX_MESSAGE_LENGTH = 2000;
  return {
    remoteJid,
    remoteJidAlt,
    phoneNumber,
    messageId: key.id || '',
    text: text.trim().slice(0, MAX_MESSAGE_LENGTH),
    fromMe: key.fromMe || false,
    timestamp: typeof msg.messageTimestamp === 'number'
      ? msg.messageTimestamp
      : Number(msg.messageTimestamp) || Math.floor(Date.now() / 1000),
    hasAttachment,
    attachmentType,
    messageType,
    pushName: msg.pushName || null,
  };
}
