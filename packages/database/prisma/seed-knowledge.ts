import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

const KNOWLEDGE_ENTRIES = [
  // ===== Location & Contact =====
  {
    category: 'contact',
    question: 'Where is Spanda Wellness located?',
    answer: 'Spanda Wellness is at B-117, Shastri Nagar, Jodhpur, Rajasthan. You can find us on Google Maps: https://maps.app.goo.gl/xM9afJhKsh3NRGv57',
    keywords: ['location', 'address', 'where', 'map', 'kahan', 'jagah', 'jodhpur', 'shastri nagar'],
    priority: 10,
  },
  {
    category: 'contact',
    question: 'How can I contact Spanda Wellness?',
    answer: 'You can reach us at +91 73892 93459 or email info@spandawellness.com. You\'re also welcome to visit us at B-117, Shastri Nagar, Jodhpur.',
    keywords: ['contact', 'phone', 'number', 'email', 'call', 'sampark', 'reach'],
    priority: 10,
  },

  // ===== Offerings =====
  {
    category: 'service',
    question: 'What yoga classes does Spanda Wellness offer?',
    answer: 'We offer classical Hatha Yoga in its purest form. Our programs include: Hatha Yoga, Weight Loss, PCOD/PCOS, Back Pain Relief, Insomnia & Mental Health, Pregnancy Yoga, Nada Yoga, Classical Vocal Music, Meditation, and Sound Healing.',
    keywords: ['yoga', 'classes', 'offerings', 'programs', 'services', 'kya', 'milta', 'course', 'hatha'],
    priority: 9,
  },
  {
    category: 'service',
    question: 'Do you offer weight loss programs?',
    answer: 'Yes! We have a dedicated weight loss program through classical yoga practices. Our approach combines asanas, pranayama, and lifestyle guidance for sustainable results. Contact us at +91 73892 93459 to know more.',
    keywords: ['weight', 'loss', 'motapa', 'vajan', 'fat', 'slim', 'reduce'],
    priority: 8,
  },
  {
    category: 'service',
    question: 'Do you have PCOD/PCOS yoga programs?',
    answer: 'Yes, we have a specialized yoga program designed for PCOD/PCOS management. It includes specific asanas, breathing techniques, and lifestyle practices. Connect with us at +91 73892 93459 for details.',
    keywords: ['pcod', 'pcos', 'hormonal', 'periods', 'irregular'],
    priority: 8,
  },
  {
    category: 'service',
    question: 'Can yoga help with back pain?',
    answer: 'Absolutely! We have a chronic back pain relief program that has helped many students. Our approach uses classical yoga postures specifically designed to strengthen the back and improve flexibility. Reach out at +91 73892 93459.',
    keywords: ['back', 'pain', 'spine', 'kamar', 'dard', 'chronic'],
    priority: 8,
  },
  {
    category: 'service',
    question: 'Do you offer meditation or sound healing?',
    answer: 'Yes! We offer dedicated Meditation sessions, Nada Yoga (sound-based meditation), and Sound Healing. These are deeply transformative practices for inner peace and mental clarity.',
    keywords: ['meditation', 'dhyan', 'sound', 'healing', 'nada', 'peace', 'mental', 'insomnia', 'sleep', 'anxiety', 'stress'],
    priority: 8,
  },
  {
    category: 'service',
    question: 'Do you have pregnancy yoga?',
    answer: 'Yes, we offer a Pregnancy Wellness module. It\'s designed to support expectant mothers with safe yoga practices. Please consult your doctor first, and then reach out to us at +91 73892 93459 for scheduling.',
    keywords: ['pregnancy', 'pregnant', 'prenatal', 'garbh', 'mother', 'baby'],
    priority: 8,
  },
  {
    category: 'service',
    question: 'Do you teach classical music?',
    answer: 'Yes! Avani teaches Classical Indian Vocal Music. She has 15+ years of experience and national-level recognition. Music is beautifully integrated with yoga at Spanda.',
    keywords: ['music', 'singing', 'vocal', 'classical', 'sangeet', 'gaana'],
    priority: 7,
  },

  // ===== Teachers =====
  {
    category: 'teacher',
    question: 'Who are the teachers at Spanda Wellness?',
    answer: 'Our lead teachers are Virendra (Isha Foundation certified Hatha Yoga teacher, 7+ years experience, 15,000+ students, Army background) and Avani (15+ years classical vocalist, national scholarships, certified from Sadhguru Gurukulam).',
    keywords: ['teacher', 'instructor', 'guru', 'coach', 'virendra', 'avani', 'who', 'teaches'],
    priority: 9,
  },
  {
    category: 'teacher',
    question: 'Tell me about Virendra',
    answer: 'Virendra is our lead Hatha Yoga teacher. He is certified by Isha Foundation with 7+ years of teaching experience and has trained 15,000+ students worldwide. His Army background brings discipline and precision to every class.',
    keywords: ['virendra', 'male', 'teacher', 'isha', 'foundation', 'army'],
    priority: 7,
  },
  {
    category: 'teacher',
    question: 'Tell me about Avani',
    answer: 'Avani is a classical vocalist with 15+ years of experience. She holds national scholarships & awards and is certified from Sadhguru Gurukulam. She beautifully integrates music and yoga in her teaching.',
    keywords: ['avani', 'female', 'teacher', 'music', 'vocalist', 'sadhguru'],
    priority: 7,
  },
  {
    category: 'teacher',
    question: 'Who runs Spanda Wellness? Who is the owner/founder?',
    answer: 'Spanda Wellness is founded and run by Virendra and Avani. Virendra is a certified Hatha Yoga teacher from Isha Foundation with 7+ years of experience, an Army background, and has trained over 15,000 students. Avani is a classical vocalist with 15+ years of experience, national scholarships, and is certified from Sadhguru Gurukulam. Together, they bring the authentic spirit of yoga and classical arts to Spanda Wellness 🙏',
    keywords: ['owner', 'founder', 'runs', 'running', 'started', 'behind', 'created', 'established', 'chalata', 'kaun', 'malik', 'head', 'director', 'management', 'run'],
    priority: 10,
  },

  // ===== Pricing & Registration =====
  {
    category: 'pricing',
    question: 'How much do yoga classes cost? What are the fees?',
    answer: 'For detailed pricing and subscription plans, please visit spandawellness.com/subscriptions or contact our team at +91 73892 93459. We\'ll be happy to find the right plan for you!',
    keywords: ['price', 'cost', 'fee', 'charge', 'kitna', 'paisa', 'rupees', 'subscription', 'plan', 'payment'],
    priority: 10,
  },
  {
    category: 'pricing',
    question: 'How do I join or register?',
    answer: 'You can register online at spandawellness.com/auth/register or visit us at B-117, Shastri Nagar, Jodhpur. You can also call us at +91 73892 93459 and we\'ll guide you through the process.',
    keywords: ['join', 'register', 'signup', 'enroll', 'start', 'admission', 'shuru'],
    priority: 10,
  },
  {
    category: 'pricing',
    question: 'What is the refund policy?',
    answer: 'For our complete refund and cancellation policy, please visit: spandawellness.com/refund-cancellation-policy. For specific questions, please contact our team at +91 73892 93459.',
    keywords: ['refund', 'cancel', 'money', 'back', 'return', 'vapas'],
    priority: 9,
  },

  // ===== Facilities =====
  {
    category: 'facility',
    question: 'What facilities are available at Spanda Wellness?',
    answer: 'We have a peaceful Sadhana Hall for yoga practice, a quiet Dhyaan Room for meditation, and beautiful green open areas for nature-based practice. The entire space is designed for inner transformation.',
    keywords: ['facility', 'facilities', 'hall', 'room', 'space', 'infrastructure', 'amenities'],
    priority: 7,
  },

  // ===== Timings =====
  {
    category: 'timing',
    question: 'What are the class timings?',
    answer: 'For the latest class schedule and timings, please contact us at +91 73892 93459. We\'ll share the current schedule and help you find a batch that works best for you.',
    keywords: ['time', 'timing', 'schedule', 'batch', 'samay', 'kab', 'morning', 'evening'],
    priority: 9,
  },

  // ===== General =====
  {
    category: 'faq',
    question: 'Is Spanda Wellness suitable for beginners?',
    answer: 'Absolutely! Our classical Hatha Yoga classes are designed for all levels — from complete beginners to advanced practitioners. Virendra guides each student personally according to their capacity.',
    keywords: ['beginner', 'new', 'start', 'first', 'naya', 'shuruat', 'level', 'experience'],
    priority: 8,
  },
  {
    category: 'faq',
    question: 'What makes Spanda Wellness different?',
    answer: 'Spanda means "the sacred vibration that creates all life." We teach Hatha Yoga in its purest classical form — not a gym-style workout. Our focus is inner transformation through authentic yogic practices, guided by certified teachers with deep experience.',
    keywords: ['different', 'special', 'unique', 'why', 'spanda', 'meaning'],
    priority: 7,
  },
  {
    category: 'faq',
    question: 'Can I do a trial class?',
    answer: 'Yes, we welcome you to experience a session! Please contact us at +91 73892 93459 to arrange a visit. Come experience the Spanda energy yourself.',
    keywords: ['trial', 'demo', 'try', 'visit', 'experience', 'free', 'test'],
    priority: 8,
  },
];

async function main() {
  console.log('🌱 Seeding Spanda Wellness knowledge base...');

  for (const entry of KNOWLEDGE_ENTRIES) {
    await prisma.knowledgeEntry.upsert({
      where: {
        id: `spanda-${entry.category}-${entry.keywords[0]}`,
      },
      update: {
        question: entry.question,
        answer: entry.answer,
        keywords: entry.keywords,
        priority: entry.priority,
      },
      create: {
        id: `spanda-${entry.category}-${entry.keywords[0]}`,
        ...entry,
      },
    });
  }

  console.log(`  ✓ ${KNOWLEDGE_ENTRIES.length} knowledge entries seeded`);
  console.log('✅ Spanda Wellness knowledge seed complete!');
}

main()
  .catch((e) => {
    console.error('❌ Seed error:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
