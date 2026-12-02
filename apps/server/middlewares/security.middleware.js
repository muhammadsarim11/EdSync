import rateLimit, { ipKeyGenerator } from 'express-rate-limit';

// -- Proxy ---------------------------------------------------------------------
// Behind a hosting proxy (Render, Railway, Heroku...) every request arrives
// from the proxy's address. Without 'trust proxy', req.ip is that address for
// every visitor, so the whole site would share one rate-limit bucket. One hop
// is trusted in production by default; TRUST_PROXY overrides it (a hop count,
// 'false', or an Express subnet list such as 'loopback, 10.0.0.0/8').
export const getTrustProxy = (env = process.env) => {
  const raw = env.TRUST_PROXY;
  if (raw === undefined || raw === '') return env.NODE_ENV === 'production' ? 1 : false;
  if (raw === 'false') return false;
  if (/^\d+$/.test(raw)) return Number(raw);
  return raw;
};

// -- Rate limits ---------------------------------------------------------------
// Limits are per visitor IP, and for sign-in style forms also per account, so
// a classroom sharing one school Wi-Fi address doesn't lock itself out while
// one person's (or one attacker's) repeated attempts still are.
const WINDOW_MS = 15 * 60 * 1000;
const num = (value, fallback) => (Number(value) > 0 ? Number(value) : fallback);

export const getRateLimits = (env = process.env) => ({
  general: num(env.RATE_LIMIT_GENERAL, 1000), // any API request, per IP
  lookup: num(env.RATE_LIMIT_LOOKUP, 120), // institute lookup on the login page, per IP
  authPerAccount: num(env.RATE_LIMIT_AUTH_PER_ACCOUNT, 10), // sign-up / invite / verify / reset, per email
  authPerIp: num(env.RATE_LIMIT_AUTH_PER_IP, 100), // the same forms, per IP across all emails
  loginFailedPerAccount: num(env.RATE_LIMIT_LOGIN_PER_ACCOUNT, 10), // failed logins, per email
  loginFailedPerIp: num(env.RATE_LIMIT_LOGIN_PER_IP, 100) // failed logins, per IP across all emails
});

const ipKey = (req) => ipKeyGenerator(req.ip || '');

// Per-account key: the email in the request body (lower-cased), scoped to the
// visitor's IP. Requests without an email fall back to the IP alone.
export const accountKey = (req) => {
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  return email ? `${ipKey(req)}|${email}` : ipKey(req);
};

const reply = (message) => ({ status: 'fail', message });

// Builds every limiter. `skip` defaults to "skip under NODE_ENV=test" so the
// functional suite isn't order-dependent; the limiter tests pass their own.
export const buildLimiters = ({ env = process.env, skip = () => env.NODE_ENV === 'test' } = {}) => {
  const limits = getRateLimits(env);
  const base = { windowMs: WINDOW_MS, standardHeaders: true, legacyHeaders: false, skip };
  const tooMany = reply('Too many attempts. Please try again later.');
  const tooManyLogins = reply('Too many failed login attempts. Please try again later.');
  return {
    general: rateLimit({
      ...base,
      limit: limits.general,
      keyGenerator: ipKey,
      message: reply('Too many requests. Please try again later.')
    }),
    lookup: rateLimit({
      ...base,
      limit: limits.lookup,
      keyGenerator: ipKey,
      message: reply('Too many lookups. Please try again later.')
    }),
    // For endpoints where a successful response is the normal outcome of both
    // real and abusive traffic (sign-up, invite accept, forgot-password,
    // resend-*), every attempt counts.
    auth: [
      rateLimit({ ...base, limit: limits.authPerIp, keyGenerator: ipKey, message: tooMany }),
      rateLimit({ ...base, limit: limits.authPerAccount, keyGenerator: accountKey, message: tooMany })
    ],
    // Login: only failed attempts count, so a user's own successful login isn't
    // penalised, but credential stuffing still is.
    login: [
      rateLimit({
        ...base,
        limit: limits.loginFailedPerIp,
        skipSuccessfulRequests: true,
        keyGenerator: ipKey,
        message: tooManyLogins
      }),
      rateLimit({
        ...base,
        limit: limits.loginFailedPerAccount,
        skipSuccessfulRequests: true,
        keyGenerator: accountKey,
        message: tooManyLogins
      })
    ]
  };
};

const limiters = buildLimiters();
export const generalLimiter = limiters.general;
export const lookupLimiter = limiters.lookup;
export const authLimiter = limiters.auth;
export const loginLimiter = limiters.login;

const isPlainObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

const stripDangerousKeys = (input) => {
  if (Array.isArray(input)) {
    input.forEach(stripDangerousKeys);
    return input;
  }

  if (!isPlainObject(input)) {
    return input;
  }

  for (const key of Object.keys(input)) {
    if (key.startsWith('$') || key.includes('.')) {
      delete input[key];
      continue;
    }
    stripDangerousKeys(input[key]);
  }

  return input;
};

export const sanitizeInput = (req, res, next) => {
  // Mutate in place rather than reassigning req.query/req.params, which are
  // getter-only on the request object in modern Express.
  stripDangerousKeys(req.body);
  stripDangerousKeys(req.params);
  stripDangerousKeys(req.query);
  next();
};
