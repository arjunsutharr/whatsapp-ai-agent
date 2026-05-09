#!/bin/bash
# ============================================
# WhatsApp AI Agent — Oracle Cloud Setup Script
# ============================================
# Run this on a fresh Oracle Cloud Ubuntu VM.
# Usage: chmod +x scripts/setup-oracle.sh && sudo ./scripts/setup-oracle.sh

set -e

echo "=========================================="
echo "  WhatsApp AI Agent — Server Setup"
echo "=========================================="

# ──────────────────────────────────────────────
# 1. System Updates
# ──────────────────────────────────────────────
echo "📦 Updating system packages..."
apt-get update -y && apt-get upgrade -y

# ──────────────────────────────────────────────
# 2. Install Node.js 22 LTS
# ──────────────────────────────────────────────
echo "📦 Installing Node.js 22..."
if ! command -v node &> /dev/null; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi
echo "   Node: $(node -v)"
echo "   npm:  $(npm -v)"

# ──────────────────────────────────────────────
# 3. Install Bun (package manager)
# ──────────────────────────────────────────────
echo "📦 Installing Bun..."
if ! command -v bun &> /dev/null; then
  curl -fsSL https://bun.sh/install | bash
  export BUN_INSTALL="$HOME/.bun"
  export PATH="$BUN_INSTALL/bin:$PATH"
  # Add to bashrc for persistence
  echo 'export BUN_INSTALL="$HOME/.bun"' >> ~/.bashrc
  echo 'export PATH="$BUN_INSTALL/bin:$PATH"' >> ~/.bashrc
fi
echo "   Bun: $(bun -v)"

# ──────────────────────────────────────────────
# 4. Install Redis
# ──────────────────────────────────────────────
echo "📦 Installing Redis..."
if ! command -v redis-server &> /dev/null; then
  apt-get install -y redis-server
fi

# Configure Redis for production
cat > /etc/redis/redis.conf.d/production.conf << 'EOF'
# Bind to localhost only (security)
bind 127.0.0.1 -::1

# Disable dangerous commands
rename-command FLUSHALL ""
rename-command FLUSHDB ""
rename-command CONFIG ""

# Memory management
maxmemory 256mb
maxmemory-policy allkeys-lru

# Persistence (append-only for durability)
appendonly yes
appendfsync everysec

# Logging
loglevel notice
logfile /var/log/redis/redis-server.log
EOF

# Create config directory if needed
mkdir -p /etc/redis/redis.conf.d

# Enable and start Redis
systemctl enable redis-server
systemctl restart redis-server
echo "   Redis: $(redis-cli ping)"

# ──────────────────────────────────────────────
# 5. Install PM2 (Process Manager)
# ──────────────────────────────────────────────
echo "📦 Installing PM2..."
npm install -g pm2
pm2 install pm2-logrotate
pm2 set pm2-logrotate:max_size 50M
pm2 set pm2-logrotate:retain 7
pm2 set pm2-logrotate:compress true

# Setup PM2 startup script (auto-start on reboot)
pm2 startup systemd -u $SUDO_USER --hp /home/$SUDO_USER

echo "   PM2: $(pm2 -v)"

# ──────────────────────────────────────────────
# 6. Configure Firewall
# ──────────────────────────────────────────────
echo "🔒 Configuring firewall..."

# Oracle Cloud uses iptables by default
# Allow SSH, HTTP, HTTPS, and server port
iptables -I INPUT -p tcp --dport 22 -j ACCEPT
iptables -I INPUT -p tcp --dport 80 -j ACCEPT
iptables -I INPUT -p tcp --dport 443 -j ACCEPT
iptables -I INPUT -p tcp --dport 3001 -j ACCEPT

# Save iptables rules
if command -v netfilter-persistent &> /dev/null; then
  netfilter-persistent save
else
  apt-get install -y iptables-persistent
  netfilter-persistent save
fi

echo "   Firewall configured (ports 22, 80, 443, 3001)"

# ──────────────────────────────────────────────
# 7. Create app directory structure
# ──────────────────────────────────────────────
APP_DIR="/home/$SUDO_USER/whatsapp-agent"
echo "📂 Setting up app directory at $APP_DIR..."

mkdir -p $APP_DIR/logs
mkdir -p $APP_DIR/auth_sessions
chown -R $SUDO_USER:$SUDO_USER $APP_DIR

# ──────────────────────────────────────────────
# Done!
# ──────────────────────────────────────────────
echo ""
echo "=========================================="
echo "  ✅ Setup Complete!"
echo "=========================================="
echo ""
echo "  Next steps:"
echo ""
echo "  1. Clone your repo:"
echo "     cd $APP_DIR"
echo "     git clone https://github.com/your-repo/whatsapp-agent.git ."
echo ""
echo "  2. Install dependencies:"
echo "     bun install"
echo ""
echo "  3. Copy and edit env file:"
echo "     cp .env.example .env"
echo "     nano .env"
echo ""
echo "  4. Generate Prisma client:"
echo "     bun run db:generate"
echo ""
echo "  5. Push DB schema (if first time):"
echo "     bun run db:push"
echo ""
echo "  6. Seed initial data:"
echo "     bun run db:seed"
echo ""
echo "  7. Start with PM2:"
echo "     pm2 start ecosystem.config.js"
echo "     pm2 save"
echo ""
echo "  8. Check logs:"
echo "     pm2 logs whatsapp-server"
echo ""
echo "  9. Scan WhatsApp QR:"
echo "     pm2 logs whatsapp-server --lines 50"
echo ""
echo "=========================================="
