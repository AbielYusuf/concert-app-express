import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createTestApp } from './helpers/app.js';

describe('GET /api/v1/health', () => {
  it('returns the Go-compatible success envelope when the database is connected', async () => {
    const app = createTestApp(async () => true);

    const response = await request(app).get('/api/v1/health');

    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toMatch(/^application\/json/);
    expect(response.body).toEqual({
      success: true,
      message: 'concert API is active',
      data: { database: 'connected' },
    });
    expect(typeof response.body.success).toBe('boolean');
    expect(typeof response.body.message).toBe('string');
  });

  it('returns 503 with the disconnected state when the database check fails', async () => {
    const app = createTestApp(async () => false);

    const response = await request(app).get('/api/v1/health');

    expect(response.status).toBe(503);
    expect(response.body).toEqual({
      success: false,
      message: 'concert API is active',
      data: { database: 'disconnected' },
    });
  });

  it('returns 503 while draining without probing the database', async () => {
    const check = vi.fn(async () => true);
    const app = createTestApp(check, () => true);
    const response = await request(app).get('/api/v1/health');
    expect(response.status).toBe(503);
    expect(response.body.data).toEqual({ database: 'disconnected' });
    expect(check).not.toHaveBeenCalled();
  });

  it('does not leak driver errors, credentials, or stack traces', async () => {
    const app = createTestApp(async () => {
      throw new Error(
        'connect ECONNREFUSED mysql://secret_user:secret_password@127.0.0.1:3309/concert_express_test',
      );
    });

    const response = await request(app).get('/api/v1/health');

    expect(response.status).toBe(503);
    expect(response.body).toEqual({
      success: false,
      message: 'concert API is active',
      data: { database: 'disconnected' },
    });

    const serialized = JSON.stringify(response.body);
    expect(serialized).not.toContain('ECONNREFUSED');
    expect(serialized).not.toContain('secret_password');
    expect(serialized).not.toContain('stack');
  });
});
