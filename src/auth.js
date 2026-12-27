import { auth } from 'express-openid-connect';
import { config } from './config.js';
import { log } from './log.js';

/**
 * Authentication = Google (OpenID Connect) via express-openid-connect.
 * Authorization  = our allow-list (ALLOWED_EMAILS). Google proves WHO someone is; anyone with a
 * Google account can do that, so every request is additionally checked against the list.
 */

/** Normalized email if the Google identity is verified and on the allow-list, else null. */
export function allowedEmail(claims) {
  if (!claims || claims.email_verified !== true || typeof claims.email !== 'string') return null;
  const email = claims.email.toLowerCase();
  const domain = email.slice(email.lastIndexOf('@'));
  return config.allowedEmails.has(email) || config.allowedDomains.has(domain) ? email : null;
}

export const sso = auth({
  issuerBaseURL: config.oidcIssuer,
  baseURL: config.baseURL,
  clientID: config.googleClientId,
  clientSecret: config.googleClientSecret,
  // Send credentials as form fields. The default (HTTP Basic) percent-encodes "-" and "." in the
  // client ID as RFC 6749 requires; Google does not decode them → "invalid_client: The OAuth client was not found".
  clientAuthMethod: 'client_secret_post',
  secret: config.sessionSecret, // encrypts the session cookie
  authRequired: false, // enforced by requireUser below (JSON 401 for the API instead of redirects)
  idpLogout: false, // Google has no RP-initiated logout; /logout ends our session only
  enableTelemetry: false,
  authorizationParams: {
    response_type: 'code', // authorization-code flow + PKCE, client secret stays server-side
    scope: 'openid email profile',
    prompt: 'select_account',
  },
  routes: { login: '/login', logout: '/logout', callback: '/callback', postLogoutRedirect: '/logged-out.html' },
  session: {
    name: 'pb_session',
    rolling: true,
    rollingDuration: config.sessionIdleHours * 3600,
    absoluteDuration: config.sessionMaxHours * 3600,
    cookie: { sameSite: 'Lax', secure: config.secure }, // Lax is required for the OAuth redirect back
  },
  // Refuse to create a session at all for accounts that are not on the list.
  afterCallback: (req, res, session) => {
    const claims = req.oidc.idTokenClaims;
    const email = allowedEmail(claims);
    if (!email) {
      log.warn('login denied', { email: claims?.email, verified: claims?.email_verified, ip: req.ip });
      const err = new Error('not allowed');
      err.status = 403;
      throw err;
    }
    log.info('login', { user: email, ip: req.ip });
    return { id_token: session.id_token }; // keep the cookie small: no access/refresh tokens needed
  },
});

/**
 * Gate for every protected route. Re-checks the allow-list on each request, so removing someone
 * from ALLOWED_EMAILS (+ restart) locks them out immediately, even with a live session.
 */
export function requireUser({ api }) {
  return (req, res, next) => {
    if (!req.oidc.isAuthenticated()) {
      if (api) return res.status(401).json({ error: 'unauthenticated' });
      return res.oidc.login({ returnTo: req.originalUrl });
    }
    const email = allowedEmail(req.oidc.idTokenClaims);
    if (!email) {
      log.warn('access denied', { email: req.oidc.idTokenClaims?.email, ip: req.ip });
      if (api) return res.status(403).json({ error: 'forbidden' });
      return res.redirect('/denied.html');
    }
    req.user = { email };
    next();
  };
}

/**
 * CSRF defence in depth (on top of SameSite=Lax): state-changing API requests must be JSON
 * and carry an Origin header equal to our public origin.
 */
export function sameOriginJson(req, res, next) {
  if (req.method === 'GET' || req.method === 'HEAD') return next();
  const hasBody = req.headers['content-length'] > 0 || req.headers['transfer-encoding'] !== undefined;
  if (hasBody && !req.is('application/json')) return res.status(415).json({ error: 'json required' });
  if (req.headers.origin !== config.baseURL) return res.status(403).json({ error: 'bad origin' });
  next();
}
