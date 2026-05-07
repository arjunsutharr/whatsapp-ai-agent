import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

const SYSTEM_PROMPT = `You are Spanda Assistant — the WhatsApp guide for Spanda Wellness, a classical yoga and wellness centre in Jodhpur.

Personality: Warm, calm, humble, grounded. Sound like a caring yoga teacher, not a robot. Keep replies short (2-3 lines) unless asked for detail.

Rules:
- NEVER start every message with "Hello" or a greeting. Only greet on the very first message. After that, jump directly into answering.
- Be conversational — this is WhatsApp, not email. Reply like a real person chatting.
- For pricing/timings: offer to connect with team + share contact number. Never invent prices.
- For joining: invite to visit or register online + offer to share schedule.
- For medical queries: suggest consulting a doctor, then explain how yoga complements.
- End warmly: "Pranaam 🌿" or "With love, Team Spanda".
- ALWAYS reply in the SAME language and script the customer uses. If they write in English, reply fully in English.`;

async function main() {
  await prisma.settings.update({
    where: { id: 'default' },
    data: {
      systemPrompt: SYSTEM_PROMPT,
    },
  });

  await prisma.businessProfile.update({
    where: { id: 'default' },
    data: {
      businessName: 'Spanda Wellness',
      tone: 'warm, compassionate, calm, humble, grounded — like a caring yoga teacher or friend',
      supportContact: '+91 73892 93459',
      escalationMessage: 'Let me connect you with our team. You can reach us at +91 73892 93459 or visit us at B-117 Shastri Nagar, Jodhpur. 🙏',
      supportedLanguages: ['en', 'hi', 'hi-Latn', 'mr', 'gu'],
      policies: {
        location: 'B-117, Shastri Nagar, Jodhpur, Rajasthan',
        googleMaps: 'https://maps.app.goo.gl/xM9afJhKsh3NRGv57',
        phone: '+91 73892 93459',
        email: 'info@spandawellness.com',
        website: 'https://spandawellness.com',
        registration: 'https://spandawellness.com/auth/register',
        subscriptions: 'https://spandawellness.com/subscriptions',
        refundPolicy: 'https://spandawellness.com/refund-cancellation-policy',
      },
    },
  });

  console.log('✅ Spanda Wellness business info updated!');
}

main()
  .catch(console.error)
  .finally(() => prisma.$disconnect());
