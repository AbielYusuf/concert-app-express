import type { MysqlClient } from '../src/config/mysql.js';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { AuthService, createTokenService } from '../src/services/auth.service.js';
import { MysqlTicketRepository } from '../src/repositories/ticket.repository.js';
import { createTicketSeed, generateTicketCode } from '../src/services/ticket.issuance.js';
import { TicketService } from '../src/services/ticket.service.js';
import { MemoryTicketRepository, memoryOrder, type MemoryState, type MemoryTicket } from './helpers/payment-memory.js';
import { testEnv } from './helpers/env.js';

const TOKEN_SECRET = 'ticket-test-secret-long-enough-123456';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nKsAAAAASUVORK5CYII=', 'base64');

function ticket(id: bigint, userId: bigint, overrides: Partial<MemoryTicket> = {}): MemoryTicket {
  const order = memoryOrder({ id: 1n, userId });
  const now = new Date();
  return {
    id,
    userId,
    orderItemId: 1n,
    seq: Number(id),
    code: `TCK-${id.toString().padStart(32, '0')}`,
    status: 'valid',
    createdAt: now,
    updatedAt: now,
    categoryName: 'Regular',
    event: order.items[0]!.event,
    orderCode: order.orderCode,
    ...overrides,
  };
}

async function setup(tickets: MemoryTicket[] = [ticket(1n, 1n)], qrGenerator?: (code: string) => Promise<Buffer>) {
  const state: MemoryState = { orders: [], payments: [], tickets };
  const repository = new MemoryTicketRepository(state);
  const service = new TicketService(repository, qrGenerator);
  const tokens = createTokenService(TOKEN_SECRET, 3600);
  const auth = new AuthService({
    findByEmail: async () => null,
    findById: async () => null,
    countByEmail: async () => 0,
    create: async () => { throw new Error('unused'); },
  }, tokens);
  const app = createApp({ env: testEnv(), checkDatabase: async () => true, authService: auth, ticketService: service });
  return { app, customer: tokens.generate(1n, 'customer'), other: tokens.generate(9n, 'customer'), admin: tokens.generate(2n, 'admin') };
}

function bearer(token: string): string {
  return `Bearer ${token}`;
}

describe('customer ticket endpoints', () => {
  it('lists only owned tickets with the Go DTO and clamped pagination', async () => {
    const x = await setup([ticket(1n, 1n), ticket(2n, 9n), ticket(3n, 1n, { createdAt: new Date(Date.now() - 1000) })]);
    const response = await request(x.app).get('/api/v1/tickets').set('Authorization', bearer(x.customer)).query({ page: 1, per_page: 200 });
    expect(response.status).toBe(200);
    expect(response.body.message).toBe('tickets retrieved');
    expect(response.body.meta).toEqual({ page: 1, per_page: 100, total: 2 });
    expect(response.body.data.map((item: { id: number }) => item.id)).toEqual([1, 3]);
    expect(response.body.data[0]).toEqual({
      id: 1,
      code: 'TCK-00000000000000000000000000000001',
      status: 'valid',
      created_at: response.body.data[0].created_at,
      category_name: 'Regular',
      event: { id: 1, title: 'Concert', event_date: '2027-01-01T00:00:00.000Z', location: 'Jakarta' },
      order_code: 'ORD-0000000000000001',
    });
    expect(response.body.data[0]).not.toHaveProperty('seq');
    expect(response.body.data[0]).not.toHaveProperty('order_item_id');
    expect((await request(x.app).get('/api/v1/tickets').set('Authorization', bearer(x.customer)).query({ page: 'bad' })).body.message).toBe('invalid pagination');
  });

  it('enforces authentication, exact customer role, and ownership on detail', async () => {
    const x = await setup([ticket(1n, 1n), ticket(2n, 9n)]);
    expect((await request(x.app).get('/api/v1/tickets')).status).toBe(401);
    expect((await request(x.app).get('/api/v1/tickets').set('Authorization', bearer(x.admin))).status).toBe(403);
    expect((await request(x.app).get('/api/v1/tickets/1').set('Authorization', bearer(x.customer))).status).toBe(200);
    expect((await request(x.app).get('/api/v1/tickets/2').set('Authorization', bearer(x.customer))).body.message).toBe('ticket not found');
    expect((await request(x.app).get('/api/v1/tickets/999').set('Authorization', bearer(x.customer))).body.message).toBe('ticket not found');
    expect((await request(x.app).get('/api/v1/tickets/nope').set('Authorization', bearer(x.customer))).body.message).toBe('invalid ticket id');
  });

  it('returns an on-demand 256px PNG QR with no-store headers', async () => {
    const x = await setup();
    const response = await request(x.app).get('/api/v1/tickets/1/qr').set('Authorization', bearer(x.customer));
    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toBe('image/png');
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['cache-control']).toBe('private, no-store');
    const image = Buffer.from(response.body);
    expect(image.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    expect(image.readUInt32BE(16)).toBe(256);
    expect(image.readUInt32BE(20)).toBe(256);
  });

  it('uses only the ticket code as the QR payload', async () => {
    const generator = vi.fn(async (_code: string) => PNG);
    const x = await setup([ticket(7n, 1n)], generator);
    const response = await request(x.app).get('/api/v1/tickets/7/qr').set('Authorization', bearer(x.customer));
    expect(response.status).toBe(200);
    expect(generator).toHaveBeenCalledExactlyOnceWith('TCK-00000000000000000000000000000007');
  });

  it('returns 404 for another customer QR and a stable 500 when QR generation fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const foreign = await setup([ticket(2n, 9n)]);
    expect((await request(foreign.app).get('/api/v1/tickets/2/qr').set('Authorization', bearer(foreign.customer))).body.message).toBe('ticket not found');
    const x = await setup([ticket(1n, 1n)], async () => { throw new Error('qr failure'); });
    const response = await request(x.app).get('/api/v1/tickets/1/qr').set('Authorization', bearer(x.customer));
    expect(response.status).toBe(500);
    expect(response.body.message).toBe('could not generate ticket qr');
  });
});

describe('ticket issuance', () => {
  it('generates unique 128-bit codes and valid per-item seeds', () => {
    const codes = Array.from({ length: 100 }, () => generateTicketCode());
    expect(new Set(codes).size).toBe(100);
    expect(codes.every((code) => /^TCK-[a-f0-9]{32}$/.test(code))).toBe(true);
    const now = new Date();
    const seed = createTicketSeed({ id: 10n, quantity: 3 }, 2, now, () => 'TCK-fixed');
    expect(seed).toEqual({ orderItemId: 10n, seq: 2, code: 'TCK-fixed', status: 'valid', createdAt: now, updatedAt: now });
  });

  it('issues the correct quantity and restarts sequence per order item', async () => {
    let code = 0;
    const repository = new MysqlTicketRepository({} as MysqlClient, () => `TCK-${(++code).toString(16).padStart(32, '0')}`);
    const created: Array<{ orderItemId: string; seq: number; code: string; status: string }> = [];
    const tx = {
      query: async () => [[{ id: 10n, quantity: 1 }, { id: 11n, quantity: 3 }]],
      execute: async (_sql: string, params: unknown[]) => {
        created.push({ orderItemId: String(params[0]), seq: Number(params[1]), code: String(params[2]), status: String(params[4]) });
        return [{ affectedRows: 1 }];
      },
    };
    await repository.issueWithinTransaction(1n, tx);
    expect(created.map((item) => [item.orderItemId, item.seq])).toEqual([['10', 1], ['11', 1], ['11', 2], ['11', 3]]);
    expect(new Set(created.map((item) => item.code)).size).toBe(4);
    expect(created.every((item) => item.status === 'valid')).toBe(true);
  });

  it('retries only ticket-code uniqueness collisions', async () => {
    let attempts = 0;
    const created: unknown[] = [];
    const repository = new MysqlTicketRepository({} as MysqlClient, () => `TCK-${(attempts + 1).toString(16).padStart(32, '0')}`);
    const tx = {
      query: async () => [[{ id: 10n, quantity: 1 }]],
      execute: async (_sql: string, params: unknown[]) => {
        attempts += 1;
        if (attempts === 1) throw { code: 'ER_DUP_ENTRY', errno: 1062, message: "Duplicate entry 'TCK-1' for key 'tickets.uq_tickets_code'" };
        created.push(params);
        return [{ affectedRows: 1 }];
      },
    };
    await repository.issueWithinTransaction(1n, tx);
    expect(attempts).toBe(2);
    expect(created).toHaveLength(1);
  });

  it('treats item-sequence collisions as hard failures without retry', async () => {
    let attempts = 0;
    const repository = new MysqlTicketRepository({} as MysqlClient, () => 'TCK-fixed');
    const tx = {
      query: async () => [[{ id: 10n, quantity: 1 }]],
      execute: async () => {
        attempts += 1;
        throw { code: 'ER_DUP_ENTRY', errno: 1062, message: "Duplicate entry '10-1' for key 'tickets.uq_tickets_item_seq'" };
      },
    };
    await expect(repository.issueWithinTransaction(1n, tx)).rejects.toMatchObject({ code: 'ER_DUP_ENTRY' });
    expect(attempts).toBe(1);
  });

  it('stops after five ticket-code collision attempts', async () => {
    let attempts = 0;
    const repository = new MysqlTicketRepository({} as MysqlClient, () => 'TCK-fixed');
    const tx = {
      query: async () => [[{ id: 10n, quantity: 1 }]],
      execute: async () => {
        attempts += 1;
        throw { code: 'ER_DUP_ENTRY', errno: 1062, message: "Duplicate entry 'TCK-fixed' for key 'tickets.uq_tickets_code'" };
      },
    };
    await expect(repository.issueWithinTransaction(1n, tx)).rejects.toMatchObject({ code: 'ER_DUP_ENTRY' });
    expect(attempts).toBe(5);
  });
});
