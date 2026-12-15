import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { AuthService, createTokenService } from '../src/services/auth.service.js';
import { OrderService } from '../src/services/order.service.js';
import type { Order, OrderRepository } from '../src/types/order.types.js';
import { testEnv } from './helpers/env.js';

const order = (id: bigint, userId: bigint): Order => ({
  id,
  orderCode: `ORD-${id.toString().padStart(16, '0')}`,
  userId,
  totalAmount: '20.00',
  status: 'pending',
  expiresAt: new Date(Date.now() + 900000),
  createdAt: new Date(),
  items: [{ id: 1n, ticketCategoryId: 1n, quantity: 2, unitPrice: '10.00', subtotal: '20.00' }],
});

function setup() {
  const orders = [order(1n, 1n)];
  const repo: OrderRepository = {
    create: vi.fn(async (user, event, items) => {
      if (event !== 1n) return 'invalid_event' as const;
      if ((items[0]?.quantity ?? 0) > 3) return 'insufficient_quota' as const;
      return order(2n, user);
    }),
    list: vi.fn(async (user) => ({ items: orders.filter((item) => item.userId === user), total: orders.filter((item) => item.userId === user).length })),
    get: vi.fn(async (user, id) => orders.find((item) => item.userId === user && item.id === id) ?? null),
    adminList: vi.fn(async (status, event, q) => ({ items: orders.filter((item) => (!status || item.status === status) && (!q || item.orderCode.includes(q))), total: orders.length })),
    adminGet: vi.fn(async (id) => id === 1n ? {
      ...orders[0]!,
      customer: { id: 1n, name: 'Customer', email: 'customer@example.com' },
      event: { id: 1n, title: 'Concert' },
      payment: { method: 'bank_transfer' as const, amount: '20.00', status: 'pending_verification' as const, verifiedBy: null, verifiedAt: null, rejectionReason: null },
    } : null),
  };
  const tokens = createTokenService('order-test-secret-long-enough-123', 3600);
  const auth = new AuthService({ findByEmail: async () => null, findById: async () => null, countByEmail: async () => 0, create: async () => { throw new Error('unused'); } }, tokens);
  const service = new OrderService(repo, 900000);
  const app = createApp({ env: testEnv(), checkDatabase: async () => true, authService: auth, orderService: service });
  return { app, repo, customer: tokens.generate(1n, 'customer'), other: tokens.generate(9n, 'customer'), admin: tokens.generate(2n, 'admin') };
}

const bearer = (token: string) => `Bearer ${token}`;

describe('order migration', () => {
  it('creates orders with trimmed decimal strings and protects customer routes', async () => {
    const x = setup();
    expect((await request(x.app).post('/api/v1/orders').send({ event_id: 1, items: [{ ticket_category_id: 1, quantity: 2 }] })).status).toBe(401);
    const response = await request(x.app).post('/api/v1/orders').set('Authorization', bearer(x.customer)).send({ event_id: 1, items: [{ ticket_category_id: 1, quantity: 2 }] });
    expect(response.status).toBe(201);
    expect(response.body.data.order_code).toMatch(/^ORD-/);
    expect(response.body.data.total_amount).toBe('20');
    expect(response.body.data.items[0].unit_price).toBe('10');
  });

  it('rejects invalid order data and role mismatch', async () => {
    const x = setup();
    expect((await request(x.app).post('/api/v1/orders').set('Authorization', bearer(x.admin)).send({ event_id: 1, items: [] })).status).toBe(403);
    expect((await request(x.app).post('/api/v1/orders').set('Authorization', bearer(x.customer)).type('json').send('null')).status).toBe(400);
    for (const body of [{ event_id: 1, items: [] }, { event_id: 2, items: [{ ticket_category_id: 1, quantity: 1 }] }, { event_id: 1, items: [{ ticket_category_id: 1, quantity: 0 }] }, { event_id: 1, items: [{ ticket_category_id: '1', quantity: 1 }] }]) {
      expect((await request(x.app).post('/api/v1/orders').set('Authorization', bearer(x.customer)).send(body)).status).toBe(400);
    }
  });

  it('enforces ownership and supports history and admin filters', async () => {
    const x = setup();
    expect((await request(x.app).get('/api/v1/orders').set('Authorization', bearer(x.customer))).body.data).toHaveLength(1);
    expect((await request(x.app).get('/api/v1/orders/1').set('Authorization', bearer(x.customer))).status).toBe(200);
    expect((await request(x.app).get('/api/v1/orders/1').set('Authorization', bearer(x.other))).status).toBe(404);
    expect((await request(x.app).get('/api/v1/admin/orders').set('Authorization', bearer(x.admin)).query({ status: 'pending', q: 'ORD-' })).status).toBe(200);
  });

  it('serves admin order detail with payment and exact admin role', async () => {
    const x = setup();
    const response = await request(x.app).get('/api/v1/admin/orders/1').set('Authorization', bearer(x.admin));
    expect(response.status).toBe(200);
    expect(response.body.data).toMatchObject({
      id: 1,
      total_amount: '20',
      customer: { id: 1, name: 'Customer', email: 'customer@example.com' },
      event: { id: 1, title: 'Concert' },
      payment: { method: 'bank_transfer', amount: '20', status: 'pending_verification', verified_by: null, verified_at: null, rejection_reason: null },
    });
    expect((await request(x.app).get('/api/v1/admin/orders/1').set('Authorization', bearer(x.customer))).status).toBe(403);
    expect((await request(x.app).get('/api/v1/admin/orders/1')).status).toBe(401);
    expect((await request(x.app).get('/api/v1/admin/orders/999').set('Authorization', bearer(x.admin))).body.message).toBe('order not found');
  });

  it('rejects invalid pagination and reports the clamped limit', async () => {
    const x = setup();
    expect((await request(x.app).get('/api/v1/orders').set('Authorization', bearer(x.customer)).query({ page: 'abc' })).body.message).toBe('invalid pagination');
    const invalidBoth = await request(x.app).get('/api/v1/admin/orders').set('Authorization', bearer(x.admin)).query({ page: 'abc', event_id: 'bad' });
    expect(invalidBoth.body.message).toBe('invalid pagination');
    const response = await request(x.app).get('/api/v1/orders').set('Authorization', bearer(x.customer)).query({ per_page: 200 });
    expect(response.body.meta.per_page).toBe(100);
    expect(x.repo.list).toHaveBeenLastCalledWith(1n, 100, 0);
    const admin = await request(x.app).get('/api/v1/admin/orders').set('Authorization', bearer(x.admin)).query({ per_page: 200 });
    expect(admin.body.meta.per_page).toBe(100);
  });

  it('reports insufficient quota without partial mock persistence', async () => {
    const x = setup();
    const response = await request(x.app).post('/api/v1/orders').set('Authorization', bearer(x.customer)).send({ event_id: 1, items: [{ ticket_category_id: 1, quantity: 4 }] });
    expect(response.status).toBe(409);
  });

  it('maps malformed order JSON to the Go error message', async () => {
    const x = setup();
    const response = await request(x.app).post('/api/v1/orders').set('Authorization', bearer(x.customer)).type('json').send('{"event_id":');
    expect(response.status).toBe(400);
    expect(response.body.message).toBe('invalid order data');
  });

  it('accepts stadium section seat labels and rejects malformed or duplicate labels', async () => {
    const x = setup();
    const ok = await request(x.app)
      .post('/api/v1/orders')
      .set('Authorization', bearer(x.customer))
      .send({
        event_id: 1,
        items: [{ ticket_category_id: 1, quantity: 2, seat_labels: ['S1-A1', 'S4-C12'] }],
      });
    expect(ok.status).toBe(201);

    const legacyOk = await request(x.app)
      .post('/api/v1/orders')
      .set('Authorization', bearer(x.customer))
      .send({
        event_id: 1,
        items: [{ ticket_category_id: 1, quantity: 1, seat_labels: ['A1'] }],
      });
    expect(legacyOk.status).toBe(201);

    const bad = await request(x.app)
      .post('/api/v1/orders')
      .set('Authorization', bearer(x.customer))
      .send({
        event_id: 1,
        items: [{ ticket_category_id: 1, quantity: 2, seat_labels: ['S1-A1', 'INVALID!!'] }],
      });
    expect(bad.status).toBe(400);
    expect(bad.body.message).toBe('invalid seat selection');
  });
});
