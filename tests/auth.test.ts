import bcrypt from 'bcryptjs';
import request from 'supertest';
import { sign } from 'jsonwebtoken';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { requireRole } from '../src/middleware/auth.js';
import { AuthService, createTokenService } from '../src/services/auth.service.js';
import type { StoredUser, UserRepository } from '../src/types/auth.types.js';
import { testEnv } from './helpers/env.js';

const SECRET = 'auth-test-secret-with-more-than-32-characters';
let nextId = 1n;
function repository(seed: StoredUser[] = []): UserRepository {
  const users = seed;
  return {
    async findByEmail(email) { return users.find((u) => u.email === email) ?? null; },
    async findById(id) { return users.find((u) => u.id === id) ?? null; },
    async countByEmail(email) { return users.filter((u) => u.email === email).length; },
    async create(input) { const user: StoredUser = { ...input, id: nextId++, deletedAt: null }; users.push(user); return user; },
  };
}
function app(seed: StoredUser[] = []) {
  const tokens = createTokenService(SECRET, 86400);
  const service = new AuthService(repository(seed), tokens);
  return { app: createApp({ env: testEnv(), checkDatabase: async () => true, authService: service }), tokens };
}
async function user(password = 'password123'): Promise<StoredUser> {
  return { id: nextId++, name: 'Existing User', email: 'existing@example.com', passwordHash: await bcrypt.hash(password, 10), role: 'customer', deletedAt: null };
}

describe('authentication contract', () => {
  it('registers a customer and excludes the password hash', async () => {
    const response = await request(app().app).post('/api/v1/auth/register').send({ name: '  Alice  ', email: 'ALICE@example.com', password: 'password123', role: 'admin' });
    expect(response.status).toBe(201);
    expect(response.body.data.user).toEqual({ id: 1, name: 'Alice', email: 'alice@example.com', role: 'customer' });
    expect(response.body.data).not.toHaveProperty('passwordHash');
    expect(response.body.data.expires_in).toBe(86400);
  });

  it('rejects duplicate, invalid, weak, and overlong registration data', async () => {
    const existing = await user();
    const target = app([existing]).app;
    expect((await request(target).post('/api/v1/auth/register').send({ name: 'x', email: existing.email, password: 'password123' })).status).toBe(409);
    expect((await request(target).post('/api/v1/auth/register').send({ name: 'x', email: 'bad', password: 'password123' })).body.message).toBe('invalid registration data');
    expect((await request(target).post('/api/v1/auth/register').send({ name: 'x', email: 'new@example.com', password: 'short' })).body.message).toBe('invalid registration data');
    expect((await request(target).post('/api/v1/auth/register').send({ name: 'x'.repeat(151), email: 'new@example.com', password: 'password123' })).body.message).toBe('invalid registration data');
    expect((await request(target).post('/api/v1/auth/register').send({ name: 'x', email: 'new@example.com', password: 'a'.repeat(73) })).body.message).toBe('invalid registration data');
  });

  it('logs in and returns compatible HS256 claims', async () => {
    const existing = await user();
    const { app: target } = app([existing]);
    const response = await request(target).post('/api/v1/auth/login').send({ email: ' EXISTING@EXAMPLE.COM ', password: 'password123' });
    expect(response.status).toBe(200);
    const payload = JSON.parse(Buffer.from(response.body.data.access_token.split('.')[1], 'base64url').toString()) as Record<string, unknown>;
    expect(payload).toMatchObject({ user_id: Number(existing.id), role: 'customer' });
    expect(typeof payload.iat).toBe('number');
    expect(typeof payload.exp).toBe('number');
  });

  it('uses generic credentials errors and rejects deleted users', async () => {
    const existing = await user();
    const deleted = { ...existing, email: 'deleted@example.com', deletedAt: new Date() };
    const target = app([existing, deleted]).app;
    for (const body of [{ email: existing.email, password: 'wrong' }, { email: 'none@example.com', password: 'password123' }, { email: deleted.email, password: 'password123' }, { email: existing.email, password: 'a'.repeat(73) }]) {
      const response = await request(target).post('/api/v1/auth/login').send(body);
      expect(response.status).toBe(401); expect(response.body).toEqual({ success: false, message: 'invalid credentials' });
    }
  });

  it('protects me, enforces expiry and HS256, and supports Go-compatible tokens', async () => {
    const existing = await user();
    const { app: target, tokens } = app([existing]);
    expect((await request(target).get('/api/v1/auth/me')).status).toBe(401);
    const token = tokens.generate(existing.id, existing.role);
    const me = await request(target).get('/api/v1/auth/me').set('Authorization', `Bearer ${token}`);
    expect(me.status).toBe(200); expect(me.body.data.user).toEqual({ id: Number(existing.id), name: existing.name, email: existing.email, role: existing.role });
    expect(me.body.data.user).not.toHaveProperty('passwordHash');
    const expired = sign({ user_id: Number(existing.id), role: existing.role }, SECRET, { algorithm: 'HS256', expiresIn: -1 });
    expect((await request(target).get('/api/v1/auth/me').set('Authorization', `Bearer ${expired}`)).status).toBe(401);
    const wrongAlgorithm = sign({ user_id: Number(existing.id), role: existing.role }, SECRET, { algorithm: 'HS384' });
    expect((await request(target).get('/api/v1/auth/me').set('Authorization', `Bearer ${wrongAlgorithm}`)).status).toBe(401);
    const invalidClaims = sign({ user_id: 0, role: 'customer' }, SECRET, { algorithm: 'HS256' });
    expect((await request(target).get('/api/v1/auth/me').set('Authorization', `Bearer ${invalidClaims}`)).status).toBe(401);
    const unsafeClaims = sign({ user_id: Number.MAX_SAFE_INTEGER + 1, role: 'customer' }, SECRET, { algorithm: 'HS256' });
    expect((await request(target).get('/api/v1/auth/me').set('Authorization', `Bearer ${unsafeClaims}`)).status).toBe(401);
  });

  it('supports admin claims and exact-role authorization', () => {
    const { tokens } = app();
    const adminClaims = tokens.parse(tokens.generate(9n, 'admin'));
    expect(adminClaims.role).toBe('admin');
    const next = vi.fn();
    requireRole('admin')({ auth: { userId: 9n, role: 'customer' } } as never, {} as never, next);
    expect(next).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 403 }));
  });
});
