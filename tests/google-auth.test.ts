import { createPublicKey, generateKeyPairSync } from 'node:crypto';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { AuthService, createTokenService } from '../src/services/auth.service.js';
import { FirebaseAuthVerifier } from '../src/services/providers/google-oauth.js';
import type { StoredUser, UserRepository } from '../src/types/auth.types.js';
import { testEnv } from './helpers/env.js';

const SECRET = 'google-auth-test-secret-with-more-than-32-chars';

function createTestRsaPair() {
  return generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
}

function signFirebaseToken(
  privateKey: string,
  projectId: string,
  kid: string,
  email = 'FirebaseFan@Example.com',
  name = 'Firebase Fan',
) {
  return jwt.sign(
    {
      sub: 'firebase-uid-123',
      email,
      email_verified: true,
      name,
    },
    privateKey,
    {
      algorithm: 'RS256',
      keyid: kid,
      audience: projectId,
      issuer: `https://securetoken.google.com/${projectId}`,
      expiresIn: 300,
    },
  );
}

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
    const { privateKey, publicKey } = createTestRsaPair();
    const projectId = 'zfest-auth-2026-748df';
    const validToken = signFirebaseToken(privateKey, projectId, 'kid-test-1');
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

  it('retries automatically after a transient network error and succeeds', async () => {
    const { privateKey, publicKey } = createTestRsaPair();
    const projectId = 'zfest-auth-2026-748df';
    const token = signFirebaseToken(privateKey, projectId, 'kid-retry-1');

    const mockFetch = vi.fn<typeof fetch>()
      .mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ 'kid-retry-1': publicKey }), {
          status: 200,
          headers: { 'Content-Type': 'application/json', 'Cache-Control': 'max-age=3600' },
        }),
      );

    const verifier = new FirebaseAuthVerifier(projectId, mockFetch);
    const profile = await verifier.verify(token);
    expect(profile).toEqual({ email: 'firebasefan@example.com', name: 'Firebase Fan' });
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it('falls back to Firebase JWK endpoint when X.509 certificate endpoint fails', async () => {
    const { privateKey, publicKey } = createTestRsaPair();
    const jwk = createPublicKey(publicKey).export({ format: 'jwk' });
    const projectId = 'zfest-auth-2026-748df';
    const token = signFirebaseToken(privateKey, projectId, 'kid-jwk-1');

    const mockFetch = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.includes('/jwk/')) {
        return new Response(JSON.stringify({ keys: [{ ...jwk, kid: 'kid-jwk-1', alg: 'RS256', use: 'sig' }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json', 'Cache-Control': 'max-age=3600' },
        });
      }
      return new Response('upstream error', { status: 503 });
    });

    const verifier = new FirebaseAuthVerifier(projectId, mockFetch);
    const profile = await verifier.verify(token);
    expect(profile).toEqual({ email: 'firebasefan@example.com', name: 'Firebase Fan' });
  });

  it('refreshes cached certs once on signing key rotation and falls back to stale cache if offline', async () => {
    const firstPair = createTestRsaPair();
    const secondPair = createTestRsaPair();
    const projectId = 'zfest-auth-2026-748df';
    const token1 = signFirebaseToken(firstPair.privateKey, projectId, 'kid-v1');
    const token2 = signFirebaseToken(secondPair.privateKey, projectId, 'kid-v2');

    let call = 0;
    const mockFetch = vi.fn<typeof fetch>(async () => {
      call += 1;
      if (call === 1) {
        return new Response(JSON.stringify({ 'kid-v1': firstPair.publicKey }), {
          status: 200,
          headers: { 'Content-Type': 'application/json', 'Cache-Control': 'max-age=60' },
        });
      }
      if (call === 2) {
        return new Response(JSON.stringify({ 'kid-v2': secondPair.publicKey }), {
          status: 200,
          headers: { 'Content-Type': 'application/json', 'Cache-Control': 'max-age=60' },
        });
      }
      throw new TypeError('network down');
    });

    const verifier = new FirebaseAuthVerifier(projectId, mockFetch);
    await expect(verifier.verify(token1)).resolves.toMatchObject({ email: 'firebasefan@example.com' });
    // Unknown kid triggers one forced refresh and succeeds with rotated key
    await expect(verifier.verify(token2)).resolves.toMatchObject({ email: 'firebasefan@example.com' });

    // Even when cache expires and network fails, stale certs still allow verification
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 120_000);
    try {
      await expect(verifier.verify(token2)).resolves.toMatchObject({ email: 'firebasefan@example.com' });
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('throws 502 when all certificate fetch attempts fail with no cached certs', async () => {
    const { privateKey } = createTestRsaPair();
    const projectId = 'zfest-auth-2026-748df';
    const token = signFirebaseToken(privateKey, projectId, 'kid-fail-1');

    const mockFetch = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('fetch failed'));
    const verifier = new FirebaseAuthVerifier(projectId, mockFetch);

    await expect(verifier.verify(token)).rejects.toMatchObject({
      statusCode: 502,
      message: 'unable to fetch firebase signing certificates',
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
