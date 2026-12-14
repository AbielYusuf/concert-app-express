import { generateKeyPairSync } from 'node:crypto';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { AuthService, createTokenService } from '../src/services/auth.service.js';
import { FirebaseAuthVerifier } from '../src/services/providers/google-oauth.js';
import type { StoredUser, UserRepository } from '../src/types/auth.types.js';
import { testEnv } from './helpers/env.js';

const SECRET = 'google-auth-test-secret-with-more-than-32-chars';

function createMemoryUsers(seed: StoredUser[] = []): UserRepository {
  let nextId = 10n;
  const users = [...seed];
  return {
    async findByEmail(email) { return users.find((u) => u.email === email) ?? null; },
    async findById(id) { return users.find((u) => u.id === id) ?? null; },
    async countByEmail(email) { return users.filter((u) => u.email === email).length; },
    async create(input) {
      const user: StoredUser = { ...input, id: nextId++, deletedAt: null };
      users.push(user);
      return user;
    },
  };
}

describe('Firebase Google Auth integration', () => {
  it('verifies RS256 Firebase ID tokens using public certs and rejects wrong project audience', async () => {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    const projectId = 'zfest-auth-2026-748df';
    const validToken = jwt.sign(
      {
        sub: 'firebase-uid-123',
        email: 'FirebaseFan@Example.com',
        email_verified: true,
        name: 'Firebase Fan',
      },
      privateKey,
      {
        algorithm: 'RS256',
        keyid: 'kid-test-1',
        audience: projectId,
        issuer: `https://securetoken.google.com/${projectId}`,
        expiresIn: 300,
      },
    );
    const wrongAudToken = jwt.sign(
      { sub: 'firebase-uid-123', email: 'fan@example.com', email_verified: true },
      privateKey,
      {
        algorithm: 'RS256',
        keyid: 'kid-test-1',
        audience: 'other-project',
        issuer: 'https://securetoken.google.com/other-project',
        expiresIn: 300,
      },
    );

    const mockFetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ 'kid-test-1': publicKey }), {
        status: 200,
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'max-age=3600' },
      }),
    );

    const verifier = new FirebaseAuthVerifier(projectId, mockFetch);
    expect(verifier.configured).toBe(true);

    const profile = await verifier.verify(validToken);
    expect(profile).toEqual({ email: 'firebasefan@example.com', name: 'Firebase Fan' });

    await expect(verifier.verify(wrongAudToken)).rejects.toMatchObject({
      statusCode: 401,
    });
  });

  it('auto-registers new customer and logs in existing user via POST /api/v1/auth/google', async () => {
    const verifier = {
      configured: true,
      verify: vi.fn().mockResolvedValue({ email: 'newgoogle@example.com', name: 'Google Fan' }),
    };
    const tokens = createTokenService(SECRET, 86400);
    const service = new AuthService(createMemoryUsers(), tokens, verifier);
    const app = createApp({ env: testEnv(), checkDatabase: async () => true, authService: service });

    const providers = await request(app).get('/api/v1/auth/providers');
    expect(providers.status).toBe(200);
    expect(providers.body.data).toEqual({
      google: { enabled: true },
    });

    const first = await request(app)
      .post('/api/v1/auth/google')
      .send({ firebase_token: 'mock-firebase-token' });
    expect(first.status).toBe(200);
    expect(first.body.data.user).toEqual({
      id: 10,
      name: 'Google Fan',
      email: 'newgoogle@example.com',
      role: 'customer',
    });
    expect(typeof first.body.data.access_token).toBe('string');

    const second = await request(app)
      .post('/api/v1/auth/google')
      .send({ firebase_token: 'mock-firebase-token' });
    expect(second.status).toBe(200);
    expect(second.body.data.user.id).toBe(10);
  });
});
