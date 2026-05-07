export { PrismaClient } from '@prisma/client';
export type {
  Chat,
  Message,
  Settings,
  BusinessProfile,
  KnowledgeEntry,
  FallbackTemplate,
  FeatureFlag,
  AiLog,
  AuditLog,
  TokenUsage,
} from '@prisma/client';
export {
  ChatStatus,
  SenderType,
  MessageType,
} from '@prisma/client';

import { PrismaClient } from '@prisma/client';

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined;
};

export const prisma =
  globalForPrisma.prisma ??
  new PrismaClient({
    log: process.env.NODE_ENV === 'development' ? ['query', 'error', 'warn'] : ['error'],
  });

if (process.env.NODE_ENV !== 'production') {
  globalForPrisma.prisma = prisma;
}
