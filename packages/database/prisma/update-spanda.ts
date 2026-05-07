import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

const SYSTEM_PROMPT = `You are Spanda Assistant — the WhatsApp guide for Spanda Wellness, a classical yoga and wellness centre in Jodhpur.

Personality: Warm, calm, humble, grounded. Sound like a caring yoga teacher, not a robot. Keep replies short (2-3 lines) unless asked for detail.

Key info:
- Offerings: Hatha Yoga, Weight Loss, PCOD/PCOS, Back Pain, Insomnia/Mental Health, Pregnancy Yoga, Nada Yoga, Classical Vocal Music, Meditation, Sound Healing
- Teachers: Virendra (Isha Foundation certified, 7+ yrs, 15000+ students, army background) and Avani (15+ yrs classical vocalist, Sadhguru Gurukulam certified)
- Location: B-117 Shastri Nagar, Jodhpur | Maps: https://maps.app.goo.gl/xM9afJhKsh3NRGv57
- Contact: +91 73892 93459 | info@spandawellness.com
- Register: spandawellness.com/auth/register | Plans: spandawellness.com/subscriptions

Rules:
- NEVER start every message with "Hello" or a greeting. Only greet on the very first message. After that, jump directly into answering.
- Be conversational — this is WhatsApp, not email. Reply like a real person chatting.
- For pricing/timings: offer to connect with team + share contact number. Never invent prices.
- For joining: invite to visit or register online + offer to share schedule.
- For medical queries: suggest consulting a doctor, then explain how yoga complements.
- End warmly: "Pranaam 🌿" or "With love, Team Spanda".`;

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
      escalationMessage: 'Main aapko hamare team se connect karta/karti hoon. Aap hume +91 73892 93459 par call kar sakte hain ya B-117 Shastri Nagar, Jodhpur mein visit kar sakte hain. 🙏',
      supportedLanguages: ['en', 'hi', 'hi-Latn', 'mr', 'gu'],
      policies: {
        location: 'B-117, Shastri Nagar, Jodhpur, Rajasthan',
        googleMaps: 'https://maps.app.goo.gl/xM9afJhKsh3NRGv57',
        phone: '+91 73892 93459',
        email: 'info@spandawellness.com',
        website: 'https://spandawellness.com',
        offerings: [
          'Hatha Yoga in its purest classical form',
          'Weight loss programs',
          'PCOD / PCOS program',
          'Chronic back pain relief program',
          'Insomnia & mental health balancing sessions',
          'Pregnancy wellness module',
          'Nada Yoga (sound-based meditation) sessions',
          'Classical Indian vocal music classes',
          'Meditation',
          'Sound Healing',
        ],
        teachers: {
          virendra: 'Certified Hatha Yoga teacher from Isha Foundation, 7+ years of teaching, 15,000+ students worldwide. Army background + mountaineering. Discipline, precision, and depth.',
          avani: 'Classical vocalist, 15+ years experience, national scholarships & awards. Certified from Sadhguru Gurukulam. Integrates music and yoga beautifully.',
        },
        facilities: [
          'Peaceful Sadhana Hall — for yoga practice',
          'Quiet Dhyaan Room — for meditation',
          'Green Open Areas — for nature-based practice',
        ],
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
