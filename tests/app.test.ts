import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { testEnv } from './helpers/env.js';
import { createTestApp } from './helpers/app.js';

describe('Express application foundation', () => {
  it('returns the standard envelope for an unknown route', async () => {
    const app = createTestApp();

    const response = await request(app).get('/api/v1/does-not-exist');

    expect(response.status).toBe(404);
    expect(response.body).toEqual({
      success: false,
      message: 'route not found',
    });
    expect(response.body).not.toHaveProperty('data');
    expect(response.headers['cache-control']).toBe('private, no-store');
    expect(response.headers['x-request-id']).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
  });

  it('returns a 400 envelope for malformed JSON bodies', async () => {
    const app = createTestApp();

    const response = await request(app)
      .post('/api/v1/health')
      .set('Content-Type', 'application/json')
      .send('{"broken":');

    expect(response.status).toBe(400);
    expect(response.body).toEqual({
      success: false,
      message: 'invalid JSON payload',
    });
  });

  it('returns a 413 envelope for oversized JSON bodies', async () => {
    const app = createTestApp();
    const response = await request(app)
      .post('/api/v1/health')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ value: 'x'.repeat(1_100_000) }));
    expect(response.status).toBe(413);
    expect(response.body).toEqual({ success: false, message: 'request body too large' });
  });

  it('applies Helmet and CORS headers to rate-limit responses', async () => {
    const env = testEnv({ RATE_LIMIT_ENABLED: 'true', RATE_LIMIT_AUTH_MAX: '1' });
    const app = createApp({ env, checkDatabase: async () => true });
    expect((await request(app).post('/api/v1/auth/login').set('Origin', env.frontendOrigin)).status).toBe(404);
    const limited = await request(app).post('/api/v1/auth/login').set('Origin', env.frontendOrigin);
    expect(limited.status).toBe(429);
    expect(limited.headers['x-content-type-options']).toBe('nosniff');
    expect(limited.headers['access-control-allow-origin']).toBe(env.frontendOrigin);
    expect(limited.headers['x-request-id']).toBeDefined();
    expect(limited.headers['retry-after']).toBeDefined();
  });

  it('allows the configured frontend origin', async () => {
    const app = createTestApp();

    const response = await request(app)
      .get('/api/v1/health')
      .set('Origin', 'http://localhost:5173');

    expect(response.status).toBe(200);
    expect(response.headers['access-control-allow-origin']).toBe('http://localhost:5173');
    expect(response.headers['access-control-expose-headers']).toContain('X-Request-ID');
  });

  it('does not grant CORS to a disallowed origin', async () => {
    const app = createTestApp();

    const response = await request(app)
      .get('/api/v1/health')
      .set('Origin', 'https://evil.example');

    expect(response.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('answers CORS preflight for the allowed origin', async () => {
    const app = createTestApp();

    const response = await request(app)
      .options('/api/v1/health')
      .set('Origin', 'http://localhost:5173')
      .set('Access-Control-Request-Method', 'GET');

    expect(response.status).toBe(204);
    expect(response.headers['access-control-allow-origin']).toBe('http://localhost:5173');
    expect(response.headers['access-control-expose-headers']).toContain('X-Request-ID');
  });

  it('applies security headers and hides the framework fingerprint', async () => {
    const app = createTestApp();

    const response = await request(app).get('/api/v1/health');

    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['x-powered-by']).toBeUndefined();
  });
});
