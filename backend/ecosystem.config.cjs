// PM2 processes for the Ubuntu server. Start from this backend directory:
//   COSMETIC_ENV_FILE=/absolute/path/outside/release.env pm2 start ecosystem.config.cjs
//   pm2 save && pm2 startup     # restore both processes after a reboot
// Secrets stay in COSMETIC_ENV_FILE; never put them in this file.
'use strict';
const envFile = process.env.COSMETIC_ENV_FILE;
if (!envFile || !require('node:path').isAbsolute(envFile))
  throw Error('Set COSMETIC_ENV_FILE to the absolute path of the production env file before pm2 start');
const env = { NODE_ENV: 'production', COSMETIC_ENV_FILE: envFile };

module.exports = {
  apps: [
    {
      name: 'cosmetic-api',
      script: 'server.js',
      cwd: __dirname,
      exec_mode: 'fork',
      instances: 1,
      env,
      autorestart: true,
      restart_delay: 5000,
      max_restarts: 20,
      kill_timeout: 10000,
      time: true,
    },
    {
      // Unpaid-order expiry, points activation/expiry and reminders; LINE only when approved.
      // Exit 0 = disabled/stopped, 2 = halted (unknown outcome / wrong DB), 3 = configuration error:
      // these are not restarted automatically; read the log and fix before `pm2 restart`.
      // Exit 1 (crash) is restarted after a delay.
      name: 'cosmetic-commerce-worker',
      script: 'workers/commerce.cjs',
      args: '--run',
      cwd: __dirname,
      exec_mode: 'fork',
      instances: 1,
      env,
      autorestart: true,
      stop_exit_codes: [0, 2, 3],
      restart_delay: 30000,
      max_restarts: 10,
      kill_timeout: 30000,
      time: true,
    },
  ],
};
