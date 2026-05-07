# WhatsApp AI Agent

A production-grade WhatsApp AI agent built with Baileys, Gemini AI, and a real-time admin dashboard. Designed for businesses like yoga studios, wellness centres, and service providers who need intelligent automated WhatsApp customer support.

## Features

### AI Pipeline
- **Gemini 2.5 Flash** — fast, cost-effective responses
- **Knowledge-grounded RAG** — PostgreSQL-based retrieval prevents hallucination
- **Confidence gating** — auto-escalates to human when unsure
- **Response sanitization** — length limits, prompt leak detection, emoji cleanup
- **Circuit breaker** — auto-disables AI on provider failures

### Anti-Ban Protection
- Message deduplication (Redis-backed)
- Rapid-message batching (4s window)
- Typing indicators with realistic delays
- Warmup period after connection
- Per-chat cooldowns between AI replies
- Human takeover auto-detection

### Admin Dashboard
- Real-time SSE updates
- Chat management with manual reply
- Knowledge base CRUD
- Token usage charts & AI health metrics
- Feature flags & emergency controls
- Audit logging

## Tech Stack

| Layer | Technology |
|-------|-----------|
| WhatsApp | Baileys (multi-device) |
| AI | Google Gemini API |
| Backend | Express 5 + TypeScript |
| Frontend | Next.js 16 + shadcn/ui + Tailwind |
| Database | PostgreSQL 16 + Prisma |
| Cache/Mutex | Redis 7 |
| Monorepo | Turborepo + pnpm |

## Quick Start

```bash
# 1. Install dependencies
pnpm install

# 2. Create environment file
cp .env.example .env
# Edit .env — fill in: GEMINI_API_KEY, ADMIN_PASSWORD, JWT_SECRET

# 3. Start PostgreSQL + Redis
docker compose up -d

# 4. Push schema + seed data
pnpm db:generate
pnpm db:push
pnpm db:seed              # Default settings, templates, flags
pnpm db:seed:knowledge    # Knowledge base entries
pnpm db:seed:spanda       # Business profile + system prompt

# 5. Start development
pnpm dev
```

- **Server**: http://localhost:3001
- **Dashboard**: http://localhost:3000
- **QR Code**: Printed in server terminal — scan with WhatsApp

## Project Structure

```
├── apps/
│   ├── server/          # Baileys + Express API
│   └── dashboard/       # Next.js 16 admin UI
├── packages/
│   ├── database/        # Prisma schema + seeds
│   ├── shared/          # Types, constants, validators
│   └── ai/              # Gemini provider, circuit breaker, sanitizer
├── docker-compose.yml   # PostgreSQL + Redis
└── turbo.json
```

## Environment Variables

| Variable | Required | Description |
|----------|----------|-------------|
| `DATABASE_URL` | ✅ | PostgreSQL connection string |
| `REDIS_URL` | ✅ | Redis connection string |
| `GEMINI_API_KEY` | ✅ | Google Gemini API key |
| `ADMIN_PASSWORD` | ✅ | Dashboard login password |
| `JWT_SECRET` | ✅ | JWT signing secret |
| `DASHBOARD_ORIGIN` | ✅ | Dashboard URL for CORS |
| `SERVER_PORT` | ❌ | Server port (default: 3001) |

## API Endpoints

| Endpoint | Method | Description |
|----------|--------|-------------|
| `/health` | GET | Health check |
| `/api/auth/login` | POST | Admin login |
| `/api/events` | GET | SSE stream |
| `/api/chats` | GET | List chats |
| `/api/chats/:id` | GET/PATCH | Chat detail |
| `/api/chats/:id/messages` | GET/POST | Messages |
| `/api/chats/:id/send` | POST | Send via WhatsApp |
| `/api/settings` | GET/PUT | AI config |
| `/api/knowledge` | GET/POST/PUT/DELETE | Knowledge base |
| `/api/feature-flags` | GET/PATCH | Feature flags |
| `/api/audit-logs` | GET | Audit logs |
| `/api/whatsapp/qr` | GET | QR code |
| `/api/emergency/pause` | POST | Emergency pause |

## Deployment

### Docker

```bash
# Server
docker build -f apps/server/Dockerfile -t wa-server .

# Dashboard
docker build -f apps/dashboard/Dockerfile \
  --build-arg NEXT_PUBLIC_API_URL=https://api.example.com \
  -t wa-dashboard .
```

### Railway
Deploy server and dashboard as separate services. Add PostgreSQL and Redis as managed addons.

## License

Private — All rights reserved.
