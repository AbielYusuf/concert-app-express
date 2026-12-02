import express from 'express';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRateLimitMiddleware, rateLimitBucket, type RateLimitConfig } from '../src/middleware/rate-limit.js';

const config = (overrides: Partial<RateLimitConfig> = {}): RateLimitConfig => ({
  enabled: true,
  windowSeconds: 60,
  limits: { auth: 2, upload: 2, order: 2, public: 2, general: 2 },
  ...overrides,
});

function appWith(config: RateLimitConfig, trustProxyHops = 0) {
  const app = express();
  if (trustProxyHops > 0) app.set('trust proxy', trustProxyHops);
  app.use(createRateLimitMiddleware(config));
  app.post('/api/v1/auth/login', (_req, res) => res.json({ success: true }));
  app.get('/api/v1/events', (_req, res) => res.json({ success: true }));
  app.get('/api/v1/health', (_req, res) => res.json({ success: true }));
  return app;
}

afterEach(() => {
  vi.useRealTimers();
});

describe('rate limiting', () => {
  it('classifies sensitive, public, and health routes into separate buckets', () => {
    expect(rateLimitBucket('POST', '/api/v1/auth/login')).toBe('auth');
    expect(rateLimitBucket('POST', '/API/V1/AUTH/LOGIN/')).toBe('auth');
    expect(rateLimitBucket('POST', '/api/v1/orders/1/payment/proof')).toBe('upload');
    expect(rateLimitBucket('POST', '/api/v1/orders')).toBe('order');
    expect(rateLimitBucket('POST', '/api/v1/admin/payments/1/verify')).toBe('order');
    expect(rateLimitBucket('GET', '/api/v1/events')).toBe('public');
    expect(rateLimitBucket('GET', '/api/v1/health')).toBeNull();
  });

  it('enforces the limit and resets after the fixed window', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-28T12:00:00.000Z'));
    const app = appWith(config());
    expect((await request(app).post('/api/v1/auth/login')).status).toBe(200);
    expect((await request(app).post('/api/v1/auth/login')).status).toBe(200);
    const limited = await request(app).post('/api/v1/auth/login');
    expect(limited.status).toBe(429);
    expect(limited.body).toEqual({ success: false, message: 'rate limit exceeded' });
    expect(limited.headers['retry-after']).toBe('60');
    vi.setSystemTime(new Date('2026-11-28T12:01:01.000Z'));
    expect((await request(app).post('/api/v1/auth/login')).status).toBe(200);
  });

  it('cannot bypass auth limits through case or trailing-slash route aliases', async () => {
    const app = appWith(config());
    expect((await request(app).post('/API/V1/AUTH/LOGIN')).status).toBe(200);
    expect((await request(app).post('/api/v1/auth/login/')).status).toBe(200);
    expect((await request(app).post('/api/v1/auth/login')).status).toBe(429);
  });

  it('ignores spoofed forwarding headers when no proxy is trusted', async () => {
    const app = appWith(config());
    for (const forwarded of ['1.2.3.4', '5.6.7.8']) {
      expect((await request(app).get('/api/v1/events').set('X-Forwarded-For', forwarded)).status).toBe(200);
    }
    const limited = await request(app).get('/api/v1/events').set('X-Forwarded-For', '9.10.11.12');
    expect(limited.status).toBe(429);
  });

  it('uses distinct client addresses only for the configured trusted proxy hops', async () => {
    const app = appWith(config(), 1);
    for (const forwarded of ['1.2.3.4', '5.6.7.8', '9.10.11.12']) {
      expect((await request(app).get('/api/v1/events').set('X-Forwarded-For', forwarded)).status).toBe(200);
    }
    expect((await request(app).get('/api/v1/events').set('X-Forwarded-For', '1.2.3.4')).status).toBe(200);
    expect((await request(app).get('/api/v1/events').set('X-Forwarded-For', '1.2.3.4')).status).toBe(429);
  });

  it('does not consume the general bucket for health probes or disabled limiting', async () => {
    const app = appWith(config({ enabled: false }));
    for (let index = 0; index < 5; index += 1) {
      expect((await request(app).get('/api/v1/health')).status).toBe(200);
      expect((await request(app).get('/api/v1/events')).status).toBe(200);
    }
  });
});
