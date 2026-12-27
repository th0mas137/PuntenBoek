import express from 'express';
import helmet from 'helmet';
import path from 'node:path';
import { config, ROOT } from './config.js';
import { log } from './log.js';
import { db, schema } from './db.js';
import { migrateLegacy } from './migrate-legacy.js';
import { api } from './api.js';
import { sso, requireUser, sameOriginJson } from './auth.js';

// Schema migrations ran when db.js loaded; now the one-time conversion of legacy data.
if (schema.from !== schema.to) log.info('database schema migrated', schema);
migrateLegacy(log);

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', config.trustProxy);

// ---- Security headers (strict CSP: no inline script/style, no third parties) -------------
app.use(helmet({
  contentSecurityPolicy: {
    useDefaults: true,
    directives: {
      'default-src': ["'self'"],
      'script-src': ["'self'"],
      'style-src': ["'self'"],
      'img-src': ["'self'", 'data:'],
      'connect-src': ["'self'"],
      'form-action': ["'self'"],
      'frame-ancestors': ["'none'"],
      'upgrade-insecure-requests': config.secure ? [] : null,
    },
  },
  strictTransportSecurity: config.secure,
}));

// ---- Request log (no bodies, no query strings: the OAuth callback carries a code) ---------
app.use((req, res, next) => {
  const start = process.hrtime.bigint();
  res.on('finish', () => {
    const p = req.originalUrl.split('?')[0];
    if (p === '/healthz') return;
    log.info('request', {
      method: req.method, path: p, status: res.statusCode,
      ms: Number((process.hrtime.bigint() - start) / 1_000_000n), ip: req.ip, user: req.user?.email,
    });
  });
  next();
});

// ---- Public (no data): health check, styles, logged-out / denied pages ----------------------
app.get('/healthz', (req, res) => res.type('text').send('ok'));
app.get('/favicon.ico', (req, res) => res.status(204).end());
app.use(express.static(path.join(ROOT, 'public'), {
  index: false,
  setHeaders: (res, file) => res.set('Cache-Control', file.endsWith('.html') ? 'no-cache' : 'public, max-age=300'),
}));

// ---- Google SSO: provides /login, /callback, /logout ---------------------------------------
app.use(sso);

// ---- API (allow-listed users only) ---------------------------------------------------------
app.use('/api',
  (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); },
  requireUser({ api: true }),
  express.json({ limit: '1mb' }),
  sameOriginJson,
  api);

// ---- The app itself (allow-listed users only; everything else → Google login) ---------------
app.use(requireUser({ api: false }), express.static(path.join(ROOT, 'app'), {
  index: 'index.html',
  setHeaders: (res) => res.set('Cache-Control', 'no-cache'),
}));
app.use((req, res) => res.status(404).type('text').send('Not found'));

// ---- Errors ------------------------------------------------------------------------------
app.use((err, req, res, next) => {
  const status = err.status || err.statusCode || 500;
  if (status >= 500) log.error('unhandled error', { path: req.path, err: err.stack || String(err) });
  // For SSO failures the provider's reason (e.g. invalid_client) is in err.error / err.error_description.
  else if (status !== 403) log.warn('request error', { path: req.path, status, err: err.message, error: err.error, detail: err.error_description });
  if (res.headersSent) return next(err);
  if (req.originalUrl.startsWith('/api/')) return res.status(status).json({ error: status >= 500 ? 'server error' : err.message });
  if (status === 403) return res.redirect('/denied.html');
  // e.g. an expired or replayed login attempt on /callback
  res.status(status).type('html').send('<!doctype html><meta charset="utf-8"><title>Fout</title>'
    + '<p>Aanmelden is niet gelukt. <a href="/login">Opnieuw proberen</a></p>');
});

// ---- Lifecycle ---------------------------------------------------------------------------
const server = app.listen(config.port, config.host, () => {
  log.info('listening', {
    url: `http://${config.host}:${config.port}`, baseURL: config.baseURL, db: config.dbPath,
    allowedEmails: config.allowedEmails.size, allowedDomains: [...config.allowedDomains], trustProxy: config.trustProxy,
  });
});

function shutdown(signal) {
  log.info('shutting down', { signal });
  server.close(() => {
    db.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 5000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.on('unhandledRejection', (e) => log.error('unhandledRejection', { err: e?.stack || String(e) }));
