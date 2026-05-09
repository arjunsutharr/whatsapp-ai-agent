#!/bin/bash
# ============================================
# Quick Deploy — Pull latest & restart
# ============================================
# Run from the app directory on your Oracle VM.
# Usage: ./scripts/deploy.sh

set -e

echo "🚀 Deploying WhatsApp AI Agent..."

# 1. Pull latest code
echo "📥 Pulling latest code..."
git pull origin main

# 2. Install dependencies
echo "📦 Installing dependencies..."
bun install

# 3. Generate Prisma client (in case schema changed)
echo "🗄️  Generating Prisma client..."
bun run db:generate

# 4. Apply DB migrations (if any)
echo "🗄️  Pushing schema changes..."
bun run db:push

# 5. Restart PM2 processes
echo "♻️  Restarting server..."
pm2 restart ecosystem.config.js

# 6. Save PM2 state
pm2 save

echo ""
echo "✅ Deploy complete!"
echo ""
echo "Check logs: pm2 logs whatsapp-server --lines 30"
