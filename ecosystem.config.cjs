// pm2 process file:  pm2 start ecosystem.config.cjs && pm2 save
// Single instance in fork mode on purpose (SQLite, single writer) → do NOT use cluster mode.
// Settings (Google client, allow-list, secret) are read from .env.
module.exports = {
  apps: [{
    name: 'puntenboek',
    script: 'src/start.js',
    cwd: __dirname,
    exec_mode: 'fork',
    instances: 1,
    max_memory_restart: '300M',
    min_uptime: '10s',   // a crash within 10 s counts as a failed start…
    max_restarts: 10,    // …and pm2 gives up after 10 instead of looping forever
    kill_timeout: 6000,
    time: true,
    env: {
      NODE_ENV: 'production',
      PORT: 3000,
      // HOST and TRUST_PROXY: set in .env (see .env.example), defaults 127.0.0.1 / 0
    },
  }],
};
