import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { AuthService, createTokenService } from '../src/services/auth.service.js';
import { LocalMediaStorage } from '../src/services/media.storage.js';
import { testEnv } from './helpers/env.js';

const PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

async function setupMediaApp() {
  const dir = await mkdtemp(join(tmpdir(), 'zfest-media-'));
  tempDirs.push(dir);
  const tokens = createTokenService('media-test-secret-which-is-long-enough', 3600);
  const auth = new AuthService(
    { findByEmail: async () => null, findById: async () => null, countByEmail: async () => 0, create: async () => { throw new Error('unused'); } },
    tokens,
  );
  const storage = new LocalMediaStorage(dir, 5_242_880);
  const app = createApp({
    env: testEnv(),
    checkDatabase: async () => true,
    authService: auth,
    mediaStorage: storage,
  });
  return {
    app,
    admin: tokens.generate(1n, 'admin'),
    customer: tokens.generate(2n, 'customer'),
  };
}

describe('admin media upload & public media serve', () => {
  it('requires admin role for upload and rejects non-image payloads', async () => {
    const { app, admin, customer } = await setupMediaApp();

    const unauth = await request(app).post('/api/v1/admin/uploads').attach('file', PNG_BYTES, 'artist.png');
    expect(unauth.status).toBe(401);

    const forbidden = await request(app)
      .post('/api/v1/admin/uploads')
      .set('Authorization', `Bearer ${customer}`)
      .attach('file', PNG_BYTES, 'artist.png');
    expect(forbidden.status).toBe(403);

    const invalidContent = await request(app)
      .post('/api/v1/admin/uploads')
      .set('Authorization', `Bearer ${admin}`)
      .attach('file', Buffer.from('not-an-image'), 'fake.png');
    expect(invalidContent.status).toBe(400);
  });

  it('uploads a valid image and serves it publicly with cross-origin resource policy', async () => {
    const { app, admin } = await setupMediaApp();

    const uploaded = await request(app)
      .post('/api/v1/admin/uploads')
      .set('Authorization', `Bearer ${admin}`)
      .attach('file', PNG_BYTES, 'poster.png');

    expect(uploaded.status).toBe(201);
    expect(uploaded.body.data.url).toMatch(/^\/api\/v1\/media\/[a-f0-9]{32}\.png$/);

    const served = await request(app).get(uploaded.body.data.url);
    expect(served.status).toBe(200);
    expect(served.headers['content-type']).toMatch(/^image\/png/);
    expect(served.headers['cross-origin-resource-policy']).toBe('cross-origin');
    expect(Buffer.compare(served.body, PNG_BYTES)).toBe(0);

    const traversal = await request(app).get('/api/v1/media/not-a-valid-file.png');
    expect(traversal.status).toBe(404);
  });
});
