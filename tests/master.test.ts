import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { AuthService, createTokenService } from '../src/services/auth.service.js';
import { MasterService } from '../src/services/master.service.js';
import type { Artist, ArtistRepository, Category, CategoryRepository, EventRecord, EventRepository } from '../src/types/master.types.js';
import { testEnv } from './helpers/env.js';

const now = new Date('2026-01-01T00:00:00Z');

function fixtures() {
  const artist: Artist = {
    id: 1n,
    name: 'Artist One',
    description: null,
    photo: null,
    createdAt: now,
    updatedAt: now,
    events: [{ id: 1n, title: 'Concert', eventDate: new Date('2026-12-01'), location: 'Hall', status: 'published' }],
  };
  const category: Category = { id: 1n, eventId: 1n, name: 'VIP', price: '100.00', quota: 10, createdAt: now, updatedAt: now };
  const event: EventRecord = {
    id: 1n,
    title: 'Concert',
    description: 'Description',
    location: 'Hall',
    eventDate: new Date('2026-12-01'),
    startTime: null,
    image: null,
    status: 'published',
    salesStatus: 'open',
    artists: [artist],
    ticketCategories: [category],
    createdAt: now,
    updatedAt: now,
  };
  const artists: ArtistRepository = {
    list: vi.fn(async () => ({ items: [artist], total: 1 })),
    get: vi.fn(async () => artist),
    create: vi.fn(async (value) => ({ ...artist, ...value, id: 2n })),
    update: vi.fn(async (_id, value) => ({ ...artist, ...value })),
    delete: vi.fn(async () => 'ok' as const),
  };
  const events: EventRepository = {
    list: vi.fn(async () => ({ items: [event], total: 1 })),
    get: vi.fn(async () => event),
    create: vi.fn(async (value) => ({ ...event, ...value, artists: [], ticketCategories: [] })),
    update: vi.fn(async (_id, value) => ({ ...event, ...value })),
    delete: vi.fn(async () => 'ok' as const),
    salesStatus: vi.fn(async (_id, status) => ({ ...event, salesStatus: status })),
    replaceArtists: vi.fn(async (_id, ids) => ({ ...event, artists: ids.map((id: bigint) => ({ ...artist, id })) })),
  };
  const categories: CategoryRepository = {
    list: vi.fn(async () => ({ items: [category], total: 1 })),
    get: vi.fn(async () => category),
    create: vi.fn(async (value) => ({ ...category, ...value })),
    update: vi.fn(async (_id, value) => ({ ...category, ...value })),
    delete: vi.fn(async () => 'ok' as const),
    availability: vi.fn(async () => [{ categoryId: 1n, name: 'VIP', quota: 10, sold: 2, reserved: 1, available: 7 }]),
  };
  return { service: new MasterService(artists, events, categories, () => now), artists, events, categories, event, artist, category };
}

function testApp() {
  const data = fixtures();
  const tokens = createTokenService('master-test-secret-which-is-long-enough', 3600);
  const auth = new AuthService({ findByEmail: async () => null, findById: async () => null, countByEmail: async () => 0, create: async () => { throw new Error('unused'); } }, tokens);
  const app = createApp({ env: testEnv(), checkDatabase: async () => true, authService: auth, masterService: data.service });
  return { ...data, app, admin: tokens.generate(1n, 'admin'), customer: tokens.generate(2n, 'customer') };
}

const bearer = (token: string) => `Bearer ${token}`;

describe('master data migration', () => {
  it('serves Go-compatible artist and raw event-list DTOs', async () => {
    const { app } = testApp();
    const artist = await request(app).get('/api/v1/artists');
    expect(artist.body.data[0]).toMatchObject({ created_at: now.toISOString(), updated_at: now.toISOString(), events: [{ id: 1, title: 'Concert' }] });
    const events = await request(app).get('/api/v1/events');
    expect(events.body.data[0]).toMatchObject({ created_at: now.toISOString(), updated_at: now.toISOString() });
    expect(events.body.data[0].artists[0]).toHaveProperty('created_at');
    expect(events.body.data[0].ticket_categories[0]).toMatchObject({ price: '100', created_at: now.toISOString() });
    expect(events.body.data[0]).not.toHaveProperty('start_time');
    expect(events.body.data[0]).not.toHaveProperty('image');
  });

  it('uses the fixed event-detail DTO and null associations for a new event', async () => {
    const { app, admin } = testApp();
    const detail = await request(app).get('/api/v1/events/1');
    expect(detail.body.data).not.toHaveProperty('created_at');
    expect(detail.body.data).toHaveProperty('start_time', null);
    expect(detail.body.data.ticket_categories[0].price).toBe('100');
    const created = await request(app).post('/api/v1/admin/events').set('Authorization', bearer(admin)).send({
      title: ' New ', description: 'Description', location: ' Hall ', event_date: '2026-12-01T00:00:00.000Z',
    });
    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({ title: 'New', location: 'Hall', status: 'draft', sales_status: 'not_started', artists: null, ticket_categories: null });
  });

  it('requires admin auth and never creates an artist during update', async () => {
    const { app, admin, artists } = testApp();
    expect((await request(app).post('/api/v1/admin/artists').send({ name: 'x' })).status).toBe(401);
    expect((await request(app).get('/api/v1/admin/events/1/availability')).status).toBe(401);
    const created = await request(app).post('/api/v1/admin/artists').set('Authorization', bearer(admin)).send({ name: 'New' });
    expect(created.status).toBe(201);
    const updated = await request(app).put('/api/v1/admin/artists/1').set('Authorization', bearer(admin)).send({ name: 'Updated' });
    expect(updated.status).toBe(200);
    expect(artists.create).toHaveBeenCalledOnce();
    expect(artists.update).toHaveBeenCalledOnce();
    expect((await request(app).put('/api/v1/admin/events/1/sales-status').set('Authorization', bearer(admin)).send({ sales_status: 'closed' })).body.data.sales_status).toBe('closed');
  });

  it('serves admin availability with exact quota definitions and role checks', async () => {
    const { app, admin, customer } = testApp();
    const response = await request(app).get('/api/v1/admin/events/1/availability').set('Authorization', bearer(admin));
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ success: true, message: 'availability retrieved', data: [{ category_id: 1, name: 'VIP', quota: 10, sold: 2, reserved: 1, available: 7 }] });
    expect((await request(app).get('/api/v1/admin/events/1/availability').set('Authorization', bearer(customer))).status).toBe(403);
  });

  it('validates category updates and invalid category ids before persistence', async () => {
    const { app, admin, categories } = testApp();
    for (const body of [{ name: ' ', price: '1', quota: 1 }, { name: 'VIP', price: '-1', quota: 1 }, { name: 'VIP', price: '1.234', quota: 1 }, { name: 'VIP', price: '1', quota: -1 }]) {
      const response = await request(app).put('/api/v1/admin/ticket-categories/1').set('Authorization', bearer(admin)).send(body);
      expect(response.status).toBe(400);
      expect(response.body.message).toBe('invalid ticket category data');
    }
    expect(categories.update).not.toHaveBeenCalled();
    const invalidId = await request(app).put('/api/v1/admin/ticket-categories/nope').set('Authorization', bearer(admin)).send({ name: 'VIP', price: '1', quota: 1 });
    expect(invalidId.status).toBe(400);
    expect(invalidId.body.message).toBe('invalid category id');
    const omitted = await request(app).post('/api/v1/admin/events/1/ticket-categories').set('Authorization', bearer(admin)).send({ name: 'Zero' });
    expect(omitted.status).toBe(201);
    expect(omitted.body.data.price).toBe('0');
    for (const [value, expected] of [['.5', '0.5'], ['1.', '1'], ['1e2', '100']] as const) {
      const response = await request(app).put('/api/v1/admin/ticket-categories/1').set('Authorization', bearer(admin)).send({ name: 'VIP', price: value, quota: 1 });
      expect(response.status).toBe(200);
      expect(response.body.data.price).toBe(expected);
    }
    const tooLarge = await request(app).put('/api/v1/admin/ticket-categories/1').set('Authorization', bearer(admin)).send({ name: 'VIP', price: '1', quota: 4_294_967_296 });
    expect(tooLarge.status).toBe(400);
  });

  it('normalizes omitted event status fields on update', async () => {
    const { service, events } = fixtures();
    await service.eventUpdate(1n, { title: 'Concert', description: 'Description', location: 'Hall', eventDate: new Date('2026-12-01'), startTime: null, image: null, status: '', salesStatus: '' });
    expect(events.update).toHaveBeenCalledWith(1n, expect.objectContaining({ status: 'draft', salesStatus: 'not_started' }));
  });

  it('rejects invalid pagination and reports clamped metadata except on event list', async () => {
    const { app, admin, artists, events } = testApp();
    expect((await request(app).get('/api/v1/artists').query({ page: 'abc' })).body.message).toBe('invalid pagination');
    const empty = await request(app).get('/api/v1/artists').query({ page: '', per_page: '' });
    expect(empty.body.meta).toMatchObject({ page: 1, per_page: 20 });
    const artistList = await request(app).get('/api/v1/artists').query({ per_page: 200 });
    expect(artistList.body.meta.per_page).toBe(100);
    expect(artists.list).toHaveBeenLastCalledWith('', 100, 0);
    const eventList = await request(app).get('/api/v1/events').query({ per_page: 200 });
    expect(eventList.body.meta.per_page).toBe(200);
    expect(events.list).toHaveBeenLastCalledWith('', '', 1, 100);
    const categories = await request(app).get('/api/v1/admin/events/1/ticket-categories').set('Authorization', bearer(admin)).query({ per_page: 200 });
    expect(categories.body.meta.per_page).toBe(100);
  });

  it('rejects impossible, zero, and non-RFC3339 event dates', async () => {
    const { app, admin } = testApp();
    for (const eventDate of ['2026-02-30T00:00:00Z', '2027-02-29T00:00:00Z', '0001-01-01T00:00:00Z', '2026-12-01']) {
      const response = await request(app).post('/api/v1/admin/events').set('Authorization', bearer(admin)).send({ title: 'Concert', description: 'Description', location: 'Hall', event_date: eventDate });
      expect(response.status).toBe(400);
      expect(response.body.message).toBe('invalid event data');
    }
  });

  it('accepts valid leap-day and offset RFC3339 boundaries', async () => {
    const { app, admin } = testApp();
    for (const [eventDate, expected] of [['2028-02-29T00:00:00Z', '2028-02-29T00:00:00.000Z'], ['2026-12-31T23:30:00-02:00', '2027-01-01T01:30:00.000Z']] as const) {
      const response = await request(app).post('/api/v1/admin/events').set('Authorization', bearer(admin)).send({ title: 'Concert', description: 'Description', location: 'Hall', event_date: eventDate });
      expect(response.status).toBe(201);
      expect(response.body.data.event_date).toBe(expected);
    }
  });

  it('maps malformed and wrongly typed master bodies to 400', async () => {
    const { app, admin } = testApp();
    const malformed = await request(app).post('/api/v1/admin/artists').set('Authorization', bearer(admin)).type('json').send('{"name":');
    expect(malformed.status).toBe(400);
    expect(malformed.body.message).toBe('invalid artist data');
    const wrongType = await request(app).post('/api/v1/admin/artists').set('Authorization', bearer(admin)).send({ name: 123 });
    expect(wrongType.status).toBe(400);
    expect(wrongType.body.message).toBe('invalid artist data');
  });

  it('stores optional artist festival metadata and rejects unsafe social URLs', async () => {
    const { app, admin } = testApp();
    const created = await request(app)
      .post('/api/v1/admin/artists')
      .set('Authorization', bearer(admin))
      .send({
        name: 'Hindia',
        description: 'Alternative Indonesian soloist',
        photo: '/api/v1/media/abcdef0123456789abcdef0123456789.jpg',
        genre: 'Indie Pop',
        origin: 'Jakarta, Indonesia',
        instagram_url: 'https://instagram.com/wordfangs',
        spotify_url: 'https://open.spotify.com/artist/123',
      });
    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({
      name: 'Hindia',
      genre: 'Indie Pop',
      origin: 'Jakarta, Indonesia',
      instagram_url: 'https://instagram.com/wordfangs',
      spotify_url: 'https://open.spotify.com/artist/123',
    });

    const badSocial = await request(app)
      .post('/api/v1/admin/artists')
      .set('Authorization', bearer(admin))
      .send({
        name: 'Bad Link Artist',
        instagram_url: 'javascript:alert(1)',
      });
    expect(badSocial.status).toBe(400);
    expect(badSocial.body.message).toBe('invalid artist data');
  });
});
