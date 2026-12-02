import { describe, it, expect } from 'vitest';
import express from 'express';
import request from 'supertest';
import {
  buildLimiters,
  getTrustProxy,
  getRateLimits,
  accountKey
} from '../middlewares/security.middleware.js';

// A small app wired like the real one (trust proxy -> JSON -> limiters), with
// the limiters switched on and low limits so each case needs few requests.
const makeApp = ({ trustProxy = 1, env = {} } = {}) => {
  const app = express();
  app.set('trust proxy', trustProxy);
  app.use(express.json());
  const l = buildLimiters({
    env: {
      RATE_LIMIT_LOOKUP: '3',
      RATE_LIMIT_AUTH_PER_ACCOUNT: '3',
      RATE_LIMIT_AUTH_PER_IP: '50',
      RATE_LIMIT_LOGIN_PER_ACCOUNT: '3',
      RATE_LIMIT_LOGIN_PER_IP: '50',
      ...env
    },
    skip: () => false
  });
  app.get('/lookup', l.lookup, (req, res) => res.json({ ok: true }));
  app.post('/register', l.auth, (req, res) => res.json({ ok: true }));
  app.post('/login', l.login, (req, res) =>
    req.body.password === 'right' ? res.json({ ok: true }) : res.status(401).json({ ok: false })
  );
  return app;
};

const from = (ip) => ({ 'X-Forwarded-For': ip });

describe('trust proxy', () => {
  it('trusts one proxy hop in production and none elsewhere by default', () => {
    expect(getTrustProxy({ NODE_ENV: 'production' })).toBe(1);
    expect(getTrustProxy({ NODE_ENV: 'development' })).toBe(false);
    expect(getTrustProxy({ NODE_ENV: 'test' })).toBe(false);
  });

  it('can be overridden with TRUST_PROXY', () => {
    expect(getTrustProxy({ NODE_ENV: 'production', TRUST_PROXY: 'false' })).toBe(false);
    expect(getTrustProxy({ TRUST_PROXY: '2' })).toBe(2);
    expect(getTrustProxy({ TRUST_PROXY: 'loopback' })).toBe('loopback');
  });

  it('gives every visitor behind the proxy their own limit', async () => {
    const app = makeApp();
    for (let i = 0; i < 3; i++)
      expect((await request(app).get('/lookup').set(from('203.0.113.1'))).status).toBe(200);
    expect((await request(app).get('/lookup').set(from('203.0.113.1'))).status).toBe(429);
    // A different visitor is unaffected.
    expect((await request(app).get('/lookup').set(from('198.51.100.7'))).status).toBe(200);
  });

  it('without trust proxy, everyone behind the proxy shares one limit (the bug this fixes)', async () => {
    const app = makeApp({ trustProxy: false });
    for (let i = 0; i < 3; i++) await request(app).get('/lookup').set(from('203.0.113.1'));
    expect((await request(app).get('/lookup').set(from('198.51.100.7'))).status).toBe(429);
  });
});

describe('sign-up / invite / reset limits', () => {
  it('counts per email, so a classroom on one network is not blocked by one person', async () => {
    const app = makeApp();
    const school = from('203.0.113.50');
    for (let i = 0; i < 3; i++) {
      expect(
        (await request(app).post('/register').set(school).send({ email: 'sara@example.com' })).status
      ).toBe(200);
    }
    expect(
      (await request(app).post('/register').set(school).send({ email: 'Sara@Example.com ' })).status
    ).toBe(429);
    // Classmates on the same Wi-Fi are fine.
    for (const email of ['bilal@example.com', 'ali@example.com', 'hina@example.com']) {
      expect((await request(app).post('/register').set(school).send({ email })).status).toBe(200);
    }
  });

  it('still caps one address across many emails', async () => {
    const app = makeApp({ env: { RATE_LIMIT_AUTH_PER_IP: '4' } });
    for (let i = 0; i < 4; i++) {
      expect(
        (
          await request(app)
            .post('/register')
            .set(from('203.0.113.9'))
            .send({ email: `u${i}@x.com` })
        ).status
      ).toBe(200);
    }
    expect(
      (await request(app).post('/register').set(from('203.0.113.9')).send({ email: 'u9@x.com' })).status
    ).toBe(429);
  });
});

describe('login limits', () => {
  it('counts only failed logins, per email', async () => {
    const app = makeApp();
    const ip = from('203.0.113.77');
    const login = (email, password) => request(app).post('/login').set(ip).send({ email, password });

    // Successful logins never use up the allowance.
    for (let i = 0; i < 5; i++) expect((await login('imran@example.com', 'right')).status).toBe(200);

    for (let i = 0; i < 3; i++) expect((await login('sara@example.com', 'wrong')).status).toBe(401);
    expect((await login('sara@example.com', 'right')).status).toBe(429);
    // Another student on the same network can still log in.
    expect((await login('bilal@example.com', 'right')).status).toBe(200);
  });
});

describe('limit settings', () => {
  it('has launch-friendly defaults and reads overrides', () => {
    expect(getRateLimits({})).toEqual({
      general: 1000,
      lookup: 120,
      authPerAccount: 10,
      authPerIp: 100,
      loginFailedPerAccount: 10,
      loginFailedPerIp: 100
    });
    expect(getRateLimits({ RATE_LIMIT_GENERAL: '2000', RATE_LIMIT_LOOKUP: 'nonsense' })).toMatchObject({
      general: 2000,
      lookup: 120
    });
  });

  it('keys accounts by address and normalised email', () => {
    const a = accountKey({ ip: '203.0.113.1', body: { email: ' Sara@Example.com' } });
    const b = accountKey({ ip: '203.0.113.1', body: { email: 'sara@example.com' } });
    const c = accountKey({ ip: '203.0.113.1', body: {} });
    expect(a).toBe(b);
    expect(c).not.toContain('|');
  });
});
