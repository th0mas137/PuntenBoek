import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Optional .env file (no dependency needed, Node >= 21.7).
const envFile = path.join(ROOT, '.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

const env = process.env;
const resolve = (p, fallback) => path.resolve(ROOT, p || fallback);

function required(name) {
  const v = env[name]?.trim();
  if (!v) throw new Error(`Missing required setting ${name} (see .env.example)`);
  return v;
}

// ---- SSO / authorization (fail fast on bad config) -------------------------------------------
const baseURL = new URL(required('BASE_URL'));
const sessionSecret = required('SESSION_SECRET');
if (sessionSecret.length < 32) throw new Error('SESSION_SECRET must be at least 32 characters');

// "a@school.be" = one person, "@school.be" = everyone with a verified address in that domain.
const allowed = required('ALLOWED_EMAILS').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
if (!allowed.length) throw new Error('ALLOWED_EMAILS is empty');
for (const a of allowed) {
  if (!/^[^@\s]*@[^@\s]+\.[^@\s]+$/.test(a)) throw new Error(`ALLOWED_EMAILS: invalid entry "${a}"`);
}

export const config = Object.freeze({
  isProd: env.NODE_ENV === 'production',
  port: Number(env.PORT) || 3000,
  // Interface to listen on. Default localhost (proxy on the same machine). When the tunnel/proxy runs
  // on another machine, use this server's LAN IP and firewall the port to the proxy's IP only.
  host: env.HOST || '127.0.0.1',
  dbPath: resolve(env.DB_PATH, 'data/puntenboek.db'),
  seedPath: resolve(env.SEED_PATH, 'data/seed.json'),   // legacy data, only used for the one-time v2 migration
  goalsPath: resolve(env.GOALS_PATH, 'data/goals.json'), // newer goal lists applied during that migration
  backupDir: resolve(env.BACKUP_DIR, 'data/backups'),
  // Which proxy may set X-Forwarded-For: a hop count (1) or, safer, the proxy's IP(s) ("10.1.30.10").
  trustProxy: /^\d+$/.test(env.TRUST_PROXY ?? '') ? Number(env.TRUST_PROXY) : (env.TRUST_PROXY || 0),

  baseURL: baseURL.origin, // public URL; Google redirect URI = BASE_URL + /callback
  secure: baseURL.protocol === 'https:',
  // Test-only override (e.g. a local mock provider). Production always uses Google.
  oidcIssuer: env.OIDC_ISSUER_TEST && env.NODE_ENV !== 'production' ? env.OIDC_ISSUER_TEST : 'https://accounts.google.com',
  googleClientId: required('GOOGLE_CLIENT_ID'),
  googleClientSecret: required('GOOGLE_CLIENT_SECRET'),
  sessionSecret,
  allowedEmails: new Set(allowed.filter((a) => !a.startsWith('@'))),
  allowedDomains: new Set(allowed.filter((a) => a.startsWith('@'))),
  // Session ends after this many hours without activity, and in any case after sessionMaxHours.
  sessionIdleHours: Number(env.SESSION_IDLE_HOURS) || 2,
  sessionMaxHours: Number(env.SESSION_MAX_HOURS) || 12,
});
