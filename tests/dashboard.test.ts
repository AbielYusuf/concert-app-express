import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { AuthService, createTokenService } from '../src/services/auth.service.js';
import { DashboardService } from '../src/services/dashboard.service.js';
import type { DashboardEventSummary, DashboardRepository, DashboardSummary } from '../src/types/dashboard.types.js';
import type { OrderStatus } from '../src/types/order.types.js';
import type { PaymentStatus } from '../src/types/payment.types.js';
import { decimalCents } from '../src/types/payment.types.js';
import { testEnv } from './helpers/env.js';

const NOW = new Date('2026-11-28T12:00:00.000Z');
const TOKEN_SECRET = 'dashboard-test-secret-long-enough-123456';

interface MemoryEvent {
  id: number;
  title: string;
}

interface MemoryOrder {
  id: number;
  status: OrderStatus;
  expiresAt: Date | null;
  items: Array<{ eventId: number; quantity: number }>;
}

interface MemoryPayment {
  orderId: number;
  amount: string;
  status: PaymentStatus;
}

function formatCents(cents: bigint): string {
  const whole = cents / 100n;
  const fraction = cents % 100n;
  if (fraction === 0n) return whole.toString();
  return `${whole}.${fraction.toString().padStart(2, '0').replace(/0+$/, '')}`;
}

export class MemoryDashboardRepository implements DashboardRepository {
  lastNow: Date | null = null;
  error: Error | null = null;

  constructor(
    private readonly events: MemoryEvent[] = [],
    private readonly orders: MemoryOrder[] = [],
    private readonly payments: MemoryPayment[] = [],
  ) {}

  async summary(now: Date): Promise<DashboardSummary> {
    this.lastNow = now;
    if (this.error !== null) throw this.error;
    const orderEvent = new Map<number, number>();
    const counts = new Map<number, number>();
    const sold = new Map<number, number>();
    const revenue = new Map<number, bigint>();
    let ticketsSold = 0;
    let pendingOrders = 0;
    let totalRevenue = 0n;

    for (const order of this.orders) {
      if (order.status === 'pending' && order.expiresAt !== null && order.expiresAt > now) pendingOrders += 1;
      if (order.items.length === 0) continue;
      const eventId = Math.min(...order.items.map((item) => item.eventId));
      orderEvent.set(order.id, eventId);
      counts.set(eventId, (counts.get(eventId) ?? 0) + 1);
      if (order.status === 'paid') {
        const quantity = order.items.reduce((total, item) => total + item.quantity, 0);
        ticketsSold += quantity;
        sold.set(eventId, (sold.get(eventId) ?? 0) + quantity);
      }
    }

    let successfulPayments = 0;
    let pendingVerificationPayments = 0;
    for (const payment of this.payments) {
      if (payment.status === 'verified') {
        successfulPayments += 1;
        const cents = decimalCents(payment.amount);
        if (cents === null) throw new Error('invalid fixture amount');
        totalRevenue += cents;
        const eventId = orderEvent.get(payment.orderId);
        if (eventId !== undefined) revenue.set(eventId, (revenue.get(eventId) ?? 0n) + cents);
      }
      if (payment.status === 'pending_verification') pendingVerificationPayments += 1;
    }

    const titles = new Map(this.events.map((event) => [event.id, event.title]));
    const ids = [...new Set([...counts.keys(), ...sold.keys(), ...revenue.keys()])].sort((a, b) => a - b);
    const perEvent: DashboardEventSummary[] = ids.map((id) => ({
      event_id: id,
      title: titles.get(id) ?? '',
      tickets_sold: sold.get(id) ?? 0,
      total_orders: counts.get(id) ?? 0,
      revenue: formatCents(revenue.get(id) ?? 0n),
    }));
    return {
      tickets_sold: ticketsSold,
      total_orders: this.orders.length,
      successful_payments: successfulPayments,
      total_revenue: formatCents(totalRevenue),
      pending_orders: pendingOrders,
      pending_verification_payments: pendingVerificationPayments,
      per_event: perEvent,
    };
  }
}

function seededRepository(): MemoryDashboardRepository {
  return new MemoryDashboardRepository(
    [{ id: 1, title: 'Konser A' }, { id: 2, title: 'Konser B' }, { id: 3, title: 'Tanpa Penjualan' }],
    [
      { id: 1, status: 'paid', expiresAt: null, items: [{ eventId: 1, quantity: 2 }, { eventId: 1, quantity: 3 }] },
      { id: 2, status: 'pending', expiresAt: new Date(NOW.getTime() + 3_600_000), items: [{ eventId: 1, quantity: 1 }] },
      { id: 3, status: 'pending', expiresAt: new Date(NOW.getTime() - 3_600_000), items: [{ eventId: 2, quantity: 4 }] },
      { id: 4, status: 'cancelled', expiresAt: null, items: [{ eventId: 2, quantity: 2 }] },
    ],
    [
      { orderId: 1, amount: '175.00', status: 'verified' },
      { orderId: 2, amount: '50.00', status: 'pending_verification' },
      { orderId: 3, amount: '40.00', status: 'pending' },
      { orderId: 4, amount: '999.99', status: 'rejected' },
    ],
  );
}

function setup(repository: DashboardRepository) {
  const tokens = createTokenService(TOKEN_SECRET, 3600);
  const auth = new AuthService({
    findByEmail: async () => null,
    findById: async () => null,
    countByEmail: async () => 0,
    create: async () => { throw new Error('unused'); },
  }, tokens);
  const app = createApp({
    env: testEnv(),
    checkDatabase: async () => true,
    authService: auth,
    dashboardService: new DashboardService(repository, () => NOW),
  });
  return { app, tokens, customer: tokens.generate(1n, 'customer'), admin: tokens.generate(9n, 'admin') };
}

function bearer(token: string): string {
  return `Bearer ${token}`;
}

describe('admin dashboard HTTP contract', () => {
  it('requires a valid token with the exact admin role', async () => {
    const repository = seededRepository();
    const x = setup(repository);
    expect((await request(x.app).get('/api/v1/admin/dashboard')).status).toBe(401);
    expect((await request(x.app).get('/api/v1/admin/dashboard').set('Authorization', 'Bearer invalid')).status).toBe(401);
    expect((await request(x.app).get('/api/v1/admin/dashboard').set('Authorization', bearer(x.customer))).status).toBe(403);
    const response = await request(x.app).get('/api/v1/admin/dashboard').set('Authorization', bearer(x.admin));
    expect(response.status).toBe(200);
    expect(repository.lastNow).toEqual(NOW);
  });

  it('returns the exact Go metrics and per-event sorting without revenue fan-out', async () => {
    const x = setup(seededRepository());
    const response = await request(x.app).get('/api/v1/admin/dashboard').set('Authorization', bearer(x.admin));
    expect(response.status).toBe(200);
    expect(response.body.message).toBe('dashboard retrieved');
    expect(response.body.data).toEqual({
      tickets_sold: 5,
      total_orders: 4,
      successful_payments: 1,
      total_revenue: '175',
      pending_orders: 1,
      pending_verification_payments: 1,
      per_event: [
        { event_id: 1, title: 'Konser A', tickets_sold: 5, total_orders: 2, revenue: '175' },
        { event_id: 2, title: 'Konser B', tickets_sold: 0, total_orders: 2, revenue: '0' },
      ],
    });
  });

  it('returns zero values and an empty array for empty data', async () => {
    const x = setup(new MemoryDashboardRepository());
    const response = await request(x.app).get('/api/v1/admin/dashboard').set('Authorization', bearer(x.admin));
    expect(response.status).toBe(200);
    expect(response.body.data).toEqual({
      tickets_sold: 0,
      total_orders: 0,
      successful_payments: 0,
      total_revenue: '0',
      pending_orders: 0,
      pending_verification_payments: 0,
      per_event: [],
    });
    expect(JSON.stringify(response.body)).not.toContain('null');
  });

  it('preserves decimal precision and counts each paid order once per event', async () => {
    const repository = new MemoryDashboardRepository(
      [{ id: 1, title: 'Konser A' }],
      [
        { id: 1, status: 'paid', expiresAt: null, items: [{ eventId: 1, quantity: 1 }] },
        { id: 2, status: 'paid', expiresAt: null, items: [{ eventId: 1, quantity: 1 }] },
      ],
      [
        { orderId: 1, amount: '0.10', status: 'verified' },
        { orderId: 2, amount: '0.20', status: 'verified' },
      ],
    );
    const x = setup(repository);
    const response = await request(x.app).get('/api/v1/admin/dashboard').set('Authorization', bearer(x.admin));
    expect(response.body.data.total_revenue).toBe('0.3');
    expect(response.body.data.per_event).toEqual([{ event_id: 1, title: 'Konser A', tickets_sold: 2, total_orders: 2, revenue: '0.3' }]);
  });

  it('does not invent filters, pagination, total-event, or status-statistic fields', async () => {
    const x = setup(seededRepository());
    const plain = await request(x.app).get('/api/v1/admin/dashboard').set('Authorization', bearer(x.admin));
    const filtered = await request(x.app).get('/api/v1/admin/dashboard').set('Authorization', bearer(x.admin)).query({ status: 'paid', page: 2, per_page: 1 });
    expect(filtered.status).toBe(200);
    expect(filtered.body.data).toEqual(plain.body.data);
    expect(Object.keys(filtered.body.data)).toEqual([
      'tickets_sold', 'total_orders', 'successful_payments', 'total_revenue', 'pending_orders', 'pending_verification_payments', 'per_event',
    ]);
    expect(Object.keys(filtered.body.data.per_event[0])).toEqual(['event_id', 'title', 'tickets_sold', 'total_orders', 'revenue']);
  });

  it('maps repository failures to the generic Go 500 response', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const repository = new MemoryDashboardRepository();
    repository.error = new Error('database details must not leak');
    const x = setup(repository);
    const response = await request(x.app).get('/api/v1/admin/dashboard').set('Authorization', bearer(x.admin));
    expect(response.status).toBe(500);
    expect(response.body).toEqual({ success: false, message: 'internal server error' });
  });
});
