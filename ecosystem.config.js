module.exports = {
  apps: [
    {
      name: 'whatsapp-server',
      script: 'apps/server/dist/index.js',
      instances: 1,
      max_memory_restart: '500M',
      exp_backoff_restart_delay: 100,
      max_restarts: 10,
      env: {
        NODE_ENV: 'production',
      },
    },
    {
      name: 'whatsapp-dashboard',
      script: 'node_modules/.bin/next',
      args: 'start',
      cwd: 'apps/dashboard',
      instances: 1,
      max_memory_restart: '300M',
      env: {
        NODE_ENV: 'production',
        PORT: 3000,
      },
    },
  ],
};
