import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

async function main() {
  console.log('🌱 Seeding database...');

  // Default settings
  await prisma.settings.upsert({
    where: { id: 'default' },
    update: {},
    create: { id: 'default' },
  });
  console.log('  ✓ Settings created');

  // Business profile
  await prisma.businessProfile.upsert({
    where: { id: 'default' },
    update: {},
    create: {
      id: 'default',
      businessName: 'Spanda Wellness',
      tone: 'warm, nurturing, knowledgeable, rooted in yogic wisdom yet approachable',
      supportContact: '+91 7389293459',
      escalationMessage: 'Main aapko hamare team se connect karta/karti hoon jo aapki behtar madad kar sakenge. Aap hume +91 7389293459 par bhi call kar sakte hain.',
      supportedLanguages: ['en', 'hi', 'hi-Latn'],
      policies: {
        location: 'B-117 Shastri Nagar, Jodhpur, Rajasthan',
        phone: '+91 7389293459',
        email: 'info@spandawellness.com',
        website: 'https://spandawellness.com',
        offerings: [
          'Hatha Yoga', 'Weight Loss Programs', 'PCOD/PCOS Program',
          'Chronic Back Pain', 'Insomnia & Mental Health', 'Pregnancy Module',
          'Nada Yoga', 'Classical Vocal Music', 'Meditation', 'Sound Healing',
        ],
        teachers: [
          'Virendra - Lead Yoga Teacher, 7+ years, Isha Foundation certified',
          'Avani - Classical Arts Director, 15+ years, Sadhguru Gurukulam certified',
        ],
        facilities: [
          'Peaceful Sadhana Hall', 'Quiet Dhyaan Room', 'Green Open Areas',
        ],
        registration: 'https://spandawellness.com/auth/register',
      },
    },
  });
  console.log('  ✓ Business profile created');

  // Fallback templates
  const templates = [
    {
      scenario: 'outage',
      message: 'We\'re experiencing a brief technical issue. Our team has been notified and will get back to you shortly. Thank you for your patience! 🙏',
    },
    {
      scenario: 'low_confidence',
      message: 'I want to make sure I give you the right answer. Let me connect you with our team for this. They\'ll be able to help you better!',
    },
    {
      scenario: 'budget_exceeded',
      message: 'Thank you for reaching out! Our team will get back to you shortly. We appreciate your patience.',
    },
    {
      scenario: 'maintenance',
      message: 'We\'re currently performing some maintenance. Our team will be available shortly. Thank you for your understanding!',
    },
    {
      scenario: 'rate_limited',
      message: 'Thank you for your messages! I\'ll respond to everything shortly. Please give me just a moment.',
    },
    {
      scenario: 'quiet_hours',
      message: 'Thank you for reaching out! We\'re currently outside our business hours. We\'ll respond first thing in the morning. 🌅',
    },
    {
      scenario: 'degraded',
      message: 'I\'m having a bit of trouble right now, but I found some information that might help. If you need more assistance, our team will follow up soon!',
    },
    {
      scenario: 'business_hours_closed',
      message: 'Our team is currently unavailable. Business hours are {businessHoursStart} - {businessHoursEnd}. We\'ve noted your message and will get back to you as soon as possible!',
    },
  ];

  for (const template of templates) {
    await prisma.fallbackTemplate.upsert({
      where: { scenario: template.scenario },
      update: {},
      create: template,
    });
  }
  console.log('  ✓ Fallback templates created');

  // Feature flags
  const flags = [
    { key: 'shadow_mode', enabled: false },
    { key: 'rag_enabled', enabled: true },
    { key: 'caching', enabled: true },
    { key: 'confidence_gating', enabled: true },
    { key: 'attachment_support', enabled: true },
    { key: 'language_detection', enabled: true },
    { key: 'abuse_detection', enabled: true },
  ];

  for (const flag of flags) {
    await prisma.featureFlag.upsert({
      where: { key: flag.key },
      update: {},
      create: { ...flag, updatedAt: new Date() },
    });
  }
  console.log('  ✓ Feature flags created');

  // Booking settings
  await prisma.bookingSettings.upsert({
    where: { id: 'default' },
    update: {},
    create: { id: 'default' },
  });
  console.log('  ✓ Booking settings created');

  // Default availability rules (Mon-Sat, 10AM-6PM, 30 min slots)
  for (let day = 1; day <= 6; day++) {
    const existing = await prisma.availabilityRule.findFirst({ where: { weekday: day } });
    if (!existing) {
      await prisma.availabilityRule.create({
        data: {
          weekday: day,
          startTime: '10:00',
          endTime: '18:00',
          slotDurationMinutes: 30,
          bufferMinutes: 15,
          isEnabled: true,
          label: 'Regular Hours',
        },
      });
    }
  }
  console.log('  ✓ Default availability rules created');

  console.log('✅ Seed complete!');
}

main()
  .catch((e) => {
    console.error('❌ Seed error:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
