module.exports = {
  apps: [
    {
      name: 'whatsapp-server',
      script: 'apps/server/src/index.ts',
      interpreter: './node_modules/.bin/tsx',
      instances: 1, // Must be 1 — WhatsApp session can't be shared
      max_memory_restart: '512M',
      exp_backoff_restart_delay: 100,
      max_restarts: 15,
      min_uptime: '10s',
      kill_timeout: 10000,
      wait_ready: true,
      listen_timeout: 30000,

      // Logging
      error_file: './logs/server-error.log',
      out_file: './logs/server-out.log',
      merge_logs: true,
      log_date_format: 'YYYY-MM-DD HH:mm:ss Z',

      env: {
        NODE_ENV: 'production',
      },
    },
  ],
};
