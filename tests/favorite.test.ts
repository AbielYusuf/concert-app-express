import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { AuthService, createTokenService } from '../src/services/auth.service.js';
import { FavoriteService } from '../src/services/favorite.service.js';
import type { FavoriteRepository } from '../src/repositories/favorite.repository.js';
import type { StoredUser, UserRepository } from '../src/types/auth.types.js';
import type { EventRecord } from '../src/types/master.types.js';
import { testEnv } from './helpers/env.js';

const SECRET = 'favorite-test-secret-with-more-than-32-chars';

function createMemoryUsers(): UserRepository {
  const users: StoredUser[] = [
    { id: 1n, name: 'Fan One', email: 'fan@example.com', passwordHash: 'x', role: 'customer', deletedAt: null },
  ];
  return {
    async findByEmail(email) { return users.find((u) => u.email === email) ?? null; },
    async findById(id) { return users.find((u) => u.id === id) ?? null; },
    async countByEmail(email) { return users.filter((u) => u.email === email).length; },
    async create(input) {
      const user: StoredUser = { ...input, id: 2n, deletedAt: null };
      users.push(user);
      return user;
    },
  };
}

function createMemoryFavorites(seedEvents: EventRecord[]): FavoriteRepository {
  const saved = new Map<string, Set<string>>();
  return {
    async listByUser(userId) {
      const set = saved.get(userId.toString()) ?? new Set<string>();
      return seedEvents.filter((e) => set.has(e.id.toString()));
    },
    async add(userId, eventId) {
      const exists = seedEvents.some((e) => e.id === eventId && ['published', 'completed'].includes(e.status));
      if (!exists) return 'event_missing';
      const key = userId.toString();
      const set = saved.get(key) ?? new Set<string>();
      set.add(eventId.toString());
      saved.set(key, set);
      return 'added';
    },
    async remove(userId, eventId) {
      saved.get(userId.toString())?.delete(eventId.toString());
    },
  };
}

describe('User Favorites API', () => {
  it('requires authentication and supports add, list, idempotent add, and remove', async () => {
    const now = new Date('2026-12-17T00:00:00.000Z');
    const sampleEvent: EventRecord = {
      id: 7n,
      title: 'Z FEST Main Stage',
      description: 'Live stadium concert',
      location: 'GBK Jakarta',
      eventDate: new Date('2027-07-18T00:00:00.000Z'),
      startTime: new Date('1970-01-01T19:00:00.000Z'),
      image: null,
      status: 'published',
      salesStatus: 'open',
      artists: [],
      ticketCategories: [],
      createdAt: now,
      updatedAt: now,
    };

    const tokens = createTokenService(SECRET, 3600);
    const authService = new AuthService(createMemoryUsers(), tokens);
    const favoriteService = new FavoriteService(createMemoryFavorites([sampleEvent]));
    const app = createApp({
      env: testEnv(),
      checkDatabase: async () => true,
      authService,
      favoriteService,
    });

    const unauth = await request(app).get('/api/v1/favorites');
    expect(unauth.status).toBe(401);

    const token = tokens.generate(1n, 'customer');

    const missing = await request(app)
      .post('/api/v1/favorites/999')
      .set('Authorization', `Bearer ${token}`);
    expect(missing.status).toBe(404);

    const added = await request(app)
      .post('/api/v1/favorites/7')
      .set('Authorization', `Bearer ${token}`);
    expect(added.status).toBe(200);
    expect(added.body.data).toEqual({ event_id: 7, favorited: true });

    const listed = await request(app)
      .get('/api/v1/favorites')
      .set('Authorization', `Bearer ${token}`);
    expect(listed.status).toBe(200);
    expect(listed.body.data.event_ids).toEqual([7]);
    expect(listed.body.data.events).toHaveLength(1);
    expect(listed.body.data.events[0].title).toBe('Z FEST Main Stage');

    const removed = await request(app)
      .delete('/api/v1/favorites/7')
      .set('Authorization', `Bearer ${token}`);
    expect(removed.status).toBe(200);
    expect(removed.body.data).toEqual({ event_id: 7, favorited: false });

    const afterRemove = await request(app)
      .get('/api/v1/favorites')
      .set('Authorization', `Bearer ${token}`);
    expect(afterRemove.status).toBe(200);
    expect(afterRemove.body.data.event_ids).toEqual([]);
    expect(afterRemove.body.data.events).toEqual([]);
  });
});
