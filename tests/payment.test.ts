import { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { AuthService, createTokenService } from '../src/services/auth.service.js';
import { LocalPaymentStorage } from '../src/services/payment.storage.js';
import { PaymentService } from '../src/services/payment.service.js';
import { UnconfiguredQRISProvider } from '../src/services/providers/unconfigured-qris.js';
import type { QRISProvider } from '../src/services/providers/qris-provider.js';
import type { Payment } from '../src/types/payment.types.js';
import { MemoryPaymentRepository, MemoryTicketIssuer, memoryOrder, memoryPayment, type MemoryOrder, type MemoryState } from './helpers/payment-memory.js';
import { testEnv } from './helpers/env.js';

const VALID_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nKsAAAAASUVORK5CYII=', 'base64');
const VALID_JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const TOKEN_SECRET = 'payment-test-secret-long-enough-123456';
const roots: string[] = [];

interface SetupOptions {
  orders?: MemoryOrder[];
  payments?: Payment[];
  bankConfigured?: boolean;
  maxUpload?: number;
  qrisProvider?: QRISProvider;
  failTicketAfter?: number;
  now?: () => Date;
}

async function setup(options: SetupOptions = {}) {
  await mkdir(join(process.cwd(), 'storage'), { recursive: true });
  const root = await mkdtemp(join(process.cwd(), 'storage', 'payment-test-'));
  roots.push(root);
  const orders = options.orders ?? [memoryOrder()];
  const state: MemoryState = { orders, payments: options.payments ?? [], tickets: [] };
  const issuer = new MemoryTicketIssuer(state, undefined, options.failTicketAfter ?? null);
  const repository = new MemoryPaymentRepository(state, issuer);
  const maxUpload = options.maxUpload ?? 5_242_880;
  const storage = new LocalPaymentStorage(root, maxUpload);
  const service = new PaymentService(
    repository,
    options.qrisProvider ?? new UnconfiguredQRISProvider(),
    storage,
    options.bankConfigured === false
      ? { bankName: '', accountHolder: '', accountNumber: '' }
      : { bankName: 'Bank Example', accountHolder: 'Concert Account', accountNumber: '123456789' },
    options.now,
  );
  const tokens = createTokenService(TOKEN_SECRET, 3600);
  const auth = new AuthService({
    findByEmail: async () => null,
    findById: async () => null,
    countByEmail: async () => 0,
    create: async () => { throw new Error('unused'); },
  }, tokens);
  const env = testEnv({ STORAGE_PATH: root, PAYMENT_MAX_UPLOAD: String(maxUpload) });
  const app = createApp({ env, checkDatabase: async () => true, authService: auth, paymentService: service });
  return {
    app,
    root,
    state,
    repository,
    storage,
    service,
    customer: tokens.generate(1n, 'customer'),
    otherCustomer: tokens.generate(9n, 'customer'),
    admin: tokens.generate(2n, 'admin'),
  };
}

function bearer(token: string): string {
  return `Bearer ${token}`;
}

function uploadProof(app: ReturnType<typeof createApp>, token: string, orderId: bigint | number = 1, buffer = VALID_PNG, filename = 'proof.png', contentType = 'image/png') {
  return request(app)
    .post(`/api/v1/orders/${orderId}/payment/proof`)
    .set('Authorization', bearer(token))
    .attach('proof', buffer, { filename, contentType });
}

beforeEach(async () => {
  await mkdir(join(process.cwd(), 'storage'), { recursive: true });
});

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('customer payment contract', () => {
  it('reports configured bank instructions and unavailable QRIS', async () => {
    const x = await setup();
    const response = await request(x.app).get('/api/v1/payments/methods').set('Authorization', bearer(x.customer));
    expect(response.status).toBe(200);
    expect(response.body.message).toBe('payment methods retrieved');
    expect(response.body.data).toEqual({
      bank_transfer: { available: true, bank_name: 'Bank Example', account_holder: 'Concert Account', account_number: '123456789' },
      qris: { available: false },
    });
  });

  it('allows bank initiation without bank configuration and keeps the order pending', async () => {
    const x = await setup({ bankConfigured: false });
    const methods = await request(x.app).get('/api/v1/payments/methods').set('Authorization', bearer(x.customer));
    expect(methods.body.data.bank_transfer.available).toBe(false);
    const response = await request(x.app).post('/api/v1/orders/1/payment').set('Authorization', bearer(x.customer)).send({ method: 'bank_transfer' });
    expect(response.status).toBe(201);
    expect(response.body.message).toBe('payment initiated');
    expect(response.body.data).toMatchObject({ id: 1, order_id: 1, method: 'bank_transfer', amount: '30', status: 'pending', rejection_reason: null });
    expect(response.body.data).not.toHaveProperty('proof_path');
    expect(response.body.data).not.toHaveProperty('provider_qr_data');
    expect(x.state.orders[0]?.status).toBe('pending');
  });

  it('rejects unauthenticated initiation and customer access to admin routes', async () => {
    const x = await setup();
    expect((await request(x.app).post('/api/v1/orders/1/payment').send({ method: 'bank_transfer' })).status).toBe(401);
    expect((await request(x.app).get('/api/v1/admin/payments').set('Authorization', bearer(x.customer))).status).toBe(403);
    expect((await request(x.app).get('/api/v1/admin/payments')).status).toBe(401);
  });

  it('enforces order ownership and maps foreign payment detail to 404', async () => {
    const foreign = memoryOrder({ id: 2n, userId: 8n });
    const x = await setup({ orders: [memoryOrder(), foreign] });
    expect((await request(x.app).post('/api/v1/orders/2/payment').set('Authorization', bearer(x.customer)).send({ method: 'bank_transfer' })).body.message).toBe('order not found');
    expect((await request(x.app).get('/api/v1/orders/2/payment').set('Authorization', bearer(x.customer))).body.message).toBe('payment not found');
  });

  it('validates IDs, methods, and request bodies', async () => {
    const x = await setup();
    expect((await request(x.app).post('/api/v1/orders/nope/payment').set('Authorization', bearer(x.customer)).send({ method: 'bank_transfer' })).body.message).toBe('invalid order id');
    expect((await request(x.app).post('/api/v1/orders/1/payment').set('Authorization', bearer(x.customer)).send({ method: 'card' })).body.message).toBe('invalid payment method');
    expect((await request(x.app).post('/api/v1/orders/1/payment').set('Authorization', bearer(x.customer)).send({ method: 1 })).body.message).toBe('invalid payment data');
    expect((await request(x.app).post('/api/v1/orders/999/payment').set('Authorization', bearer(x.customer)).send({ method: 'bank_transfer' })).body.message).toBe('order not found');
    expect((await request(x.app).post('/api/v1/orders/999/payment').set('Authorization', bearer(x.customer)).send({ method: 'card' })).body.message).toBe('order not found');
    expect((await request(x.app).post('/api/v1/orders/1/payment').set('Authorization', bearer(x.customer)).send({ method: null })).body.message).toBe('invalid payment method');
  });

  it('maps malformed payment JSON to the Go error message', async () => {
    const x = await setup();
    const response = await request(x.app)
      .post('/api/v1/orders/1/payment')
      .set('Authorization', bearer(x.customer))
      .type('json')
      .send('{"method":');
    expect(response.status).toBe(400);
    expect(response.body.message).toBe('invalid payment data');
  });

  it('rejects cancelled, expired, paid, and time-expired orders', async () => {
    const x = await setup();
    for (const status of ['cancelled', 'expired', 'paid'] as const) {
      x.state.orders[0]!.status = status;
      const response = await request(x.app).post('/api/v1/orders/1/payment').set('Authorization', bearer(x.customer)).send({ method: 'bank_transfer' });
      expect(response.status).toBe(409);
      expect(response.body.message).toBe('order is not eligible for payment');
    }
    x.state.orders[0]!.status = 'pending';
    x.state.orders[0]!.expiresAt = new Date(Date.now() - 1);
    expect((await request(x.app).post('/api/v1/orders/1/payment').set('Authorization', bearer(x.customer)).send({ method: 'bank_transfer' })).status).toBe(409);
  });

  it('treats a null expiry as no expiry', async () => {
    const x = await setup({ orders: [memoryOrder({ expiresAt: null })] });
    expect((await request(x.app).post('/api/v1/orders/1/payment').set('Authorization', bearer(x.customer)).send({ method: 'bank_transfer' })).status).toBe(201);
  });

  it('rejects duplicate payment rows', async () => {
    const order = memoryOrder();
    const x = await setup({ orders: [order], payments: [memoryPayment(order)] });
    const response = await request(x.app).post('/api/v1/orders/1/payment').set('Authorization', bearer(x.customer)).send({ method: 'bank_transfer' });
    expect(response.status).toBe(409);
    expect(response.body.message).toBe('payment already exists');
  });

  it('rejects QRIS before duplicate lookup when no provider is configured', async () => {
    const order = memoryOrder();
    const x = await setup({ orders: [order], payments: [memoryPayment(order)] });
    const response = await request(x.app).post('/api/v1/orders/1/payment').set('Authorization', bearer(x.customer)).send({ method: 'qris' });
    expect(response.status).toBe(503);
    expect(response.body.message).toBe('qris provider is not configured');
    expect(x.state.payments).toHaveLength(1);
  });

  it('checks duplicate payment before calling a configured QRIS provider', async () => {
    const order = memoryOrder();
    const create = vi.fn(async () => ({ providerReference: 'reference', providerQrData: 'data', providerExpiresAt: new Date() }));
    const x = await setup({ orders: [order], payments: [memoryPayment(order)], qrisProvider: { configured: true, create } });
    const response = await request(x.app).post('/api/v1/orders/1/payment').set('Authorization', bearer(x.customer)).send({ method: 'qris' });
    expect(response.status).toBe(409);
    expect(response.body.message).toBe('payment already exists');
    expect(create).not.toHaveBeenCalled();
  });

  it('reinitiates a rejected payment on the same row and clears verification metadata', async () => {
    const order = memoryOrder({ totalAmount: '40.00' });
    const payment = memoryPayment(order, {
      status: 'rejected',
      amount: '30.00',
      rejectionReason: 'blurred proof',
      verifiedBy: 2n,
      verifiedAt: new Date(),
      proofPath: 'storage/payment-proofs/old.png',
      providerReference: 'old-reference',
      providerQrData: 'old-qr-data',
      providerExpiresAt: new Date(),
    });
    const x = await setup({ orders: [order], payments: [payment] });
    const response = await request(x.app).post('/api/v1/orders/1/payment').set('Authorization', bearer(x.customer)).send({ method: 'bank_transfer' });
    expect(response.status).toBe(201);
    expect(response.body.data).toMatchObject({ id: 1, amount: '40', status: 'pending', rejection_reason: null, provider_reference: null, provider_expires_at: null });
    expect(x.state.payments).toHaveLength(1);
    expect(x.state.payments[0]?.proofPath).toBe('storage/payment-proofs/old.png');
  });

  it('returns customer payment detail and status without internal fields', async () => {
    const order = memoryOrder();
    const payment = memoryPayment(order, { status: 'rejected', rejectionReason: 'invalid proof' });
    const x = await setup({ orders: [order], payments: [payment] });
    const response = await request(x.app).get('/api/v1/orders/1/payment').set('Authorization', bearer(x.customer));
    expect(response.status).toBe(200);
    expect(response.body.data).toMatchObject({ status: 'rejected', rejection_reason: 'invalid proof' });
    expect(response.body.data).not.toHaveProperty('verified_by');
    expect(response.body.data).not.toHaveProperty('proof_path');
    expect(response.body.data).not.toHaveProperty('provider_qr_data');
  });
});

describe('payment proof upload', () => {
  it('verifies configured storage is writable before serving uploads', async () => {
    const x = await setup();
    await expect(x.storage.ensureReady()).resolves.toBeUndefined();
  });

  it('uploads a valid proof and keeps the order pending', async () => {
    const order = memoryOrder();
    const payment = memoryPayment(order);
    const x = await setup({ orders: [order], payments: [payment] });
    const response = await uploadProof(x.app, x.customer);
    expect(response.status).toBe(201);
    expect(response.body.message).toBe('payment proof uploaded');
    expect(response.body.data.status).toBe('pending_verification');
    expect(x.state.orders[0]?.status).toBe('pending');
    expect(x.state.tickets).toHaveLength(0);
    expect(payment.proofPath).toMatch(/payment-test-[^/]+\/[a-f0-9]{32}\.png$/);
    await expect(access(resolve(payment.proofPath!))).resolves.toBeUndefined();
  });

  it('rejects an invalid proof order id before multipart processing', async () => {
    const x = await setup();
    const response = await request(x.app)
      .post('/api/v1/orders/nope/payment/proof')
      .set('Authorization', bearer(x.customer))
      .attach('proof', VALID_PNG, { filename: 'proof.png', contentType: 'image/png' });
    expect(response.status).toBe(400);
    expect(response.body.message).toBe('invalid order id');
  });

  it('rejects missing, oversized, bad-extension, and bad-signature files', async () => {
    const order = memoryOrder();
    const payment = memoryPayment(order);
    const x = await setup({ orders: [order], payments: [payment] });
    expect((await request(x.app).post('/api/v1/orders/1/payment/proof').set('Authorization', bearer(x.customer))).body.message).toBe('payment proof is required');

    const small = await setup({ orders: [memoryOrder()], payments: [memoryPayment(memoryOrder({ id: 1n }))], maxUpload: 8 });
    expect((await uploadProof(small.app, small.customer, 1, VALID_PNG)).body.message).toBe('file too large');
    expect((await uploadProof(x.app, x.customer, 1, VALID_PNG, 'proof.txt')).body.message).toBe('invalid file extension');
    expect((await uploadProof(x.app, x.customer, 1, Buffer.from('not an image'), 'proof.png')).body.message).toBe('invalid file content');
  });

  it('rejects additional multipart files instead of buffering an unbounded upload', async () => {
    const order = memoryOrder();
    const payment = memoryPayment(order);
    const x = await setup({ orders: [order], payments: [payment] });
    const response = await request(x.app)
      .post('/api/v1/orders/1/payment/proof')
      .set('Authorization', bearer(x.customer))
      .attach('proof', VALID_PNG, { filename: 'one.png', contentType: 'image/png' })
      .attach('proof', VALID_PNG, { filename: 'two.png', contentType: 'image/png' });
    expect(response.status).toBe(400);
    expect(response.body.message).toBe('payment proof is required');
    expect(x.state.tickets).toHaveLength(0);
  });

  it('ignores client MIME and preserves Go extension-based serving behavior', async () => {
    const order = memoryOrder();
    const payment = memoryPayment(order);
    const x = await setup({ orders: [order], payments: [payment] });
    const uploaded = await uploadProof(x.app, x.customer, 1, VALID_JPEG, 'proof.png', 'text/plain');
    expect(uploaded.status).toBe(201);
    const proof = await request(x.app).get('/api/v1/admin/payments/1/proof').set('Authorization', bearer(x.admin));
    expect(proof.status).toBe(200);
    expect(proof.headers['content-type']).toBe('image/png');
    expect(proof.body).toEqual(VALID_JPEG);
  });

  it('rejects foreign orders and verified payments', async () => {
    const order = memoryOrder();
    const foreign = memoryOrder({ id: 2n, userId: 8n });
    const payment = memoryPayment(order, { status: 'verified' });
    const x = await setup({ orders: [order, foreign], payments: [payment] });
    const save = vi.spyOn(x.storage, 'save');
    expect((await uploadProof(x.app, x.otherCustomer, 2)).body.message).toBe('payment not found');
    expect(save).not.toHaveBeenCalled();
    expect(await readdir(x.root)).toEqual([]);
    const response = await uploadProof(x.app, x.customer);
    expect(response.status).toBe(409);
    expect(response.body.message).toBe('order is not eligible for payment');
    expect(save).not.toHaveBeenCalled();
  });

  it('rejects a foreign order before multipart size or signature processing', async () => {
    const order = memoryOrder();
    const foreign = memoryOrder({ id: 2n, userId: 8n });
    const x = await setup({ orders: [order, foreign], payments: [memoryPayment(order)], maxUpload: 8 });
    const save = vi.spyOn(x.storage, 'save');
    const response = await uploadProof(x.app, x.otherCustomer, 2);
    expect(response.status).toBe(404);
    expect(response.body.message).toBe('payment not found');
    expect(save).not.toHaveBeenCalled();
    expect(await readdir(x.root)).toEqual([]);
  });

  it('allows direct proof resubmission from rejected status', async () => {
    const order = memoryOrder();
    const payment = memoryPayment(order, { status: 'rejected', rejectionReason: 'bad proof', verifiedBy: 2n, verifiedAt: new Date() });
    const x = await setup({ orders: [order], payments: [payment] });
    const response = await uploadProof(x.app, x.customer);
    expect(response.status).toBe(201);
    expect(response.body.data).toMatchObject({ status: 'pending_verification', rejection_reason: null });
    expect(payment.verifiedBy).toBeNull();
    expect(payment.verifiedAt).toBeNull();
  });

  it('deletes the old proof only after a successful replacement', async () => {
    const order = memoryOrder();
    const payment = memoryPayment(order, { status: 'pending_verification' });
    const x = await setup({ orders: [order], payments: [payment] });
    const oldPath = await x.storage.save({ buffer: VALID_PNG, originalname: 'old.png' });
    payment.proofPath = oldPath;
    const response = await uploadProof(x.app, x.customer);
    expect(response.status).toBe(201);
    expect(payment.proofPath).not.toBe(oldPath);
    await expect(access(resolve(oldPath))).rejects.toThrow();
    await expect(access(resolve(payment.proofPath!))).resolves.toBeUndefined();
  });

  it('preserves the old proof and removes the new file when the database update fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const order = memoryOrder();
    const payment = memoryPayment(order, { status: 'pending_verification' });
    const x = await setup({ orders: [order], payments: [payment] });
    const oldPath = await x.storage.save({ buffer: VALID_PNG, originalname: 'old.png' });
    payment.proofPath = oldPath;
    const oldContent = await readFile(resolve(oldPath));
    x.repository.proofUpdateError = new Error('forced database failure');
    const response = await uploadProof(x.app, x.customer);
    expect(response.status).toBe(500);
    expect(response.body.message).toBe('internal server error');
    expect(payment.proofPath).toBe(oldPath);
    expect(await readFile(resolve(oldPath))).toEqual(oldContent);
    expect(await readdir(x.root)).toEqual([oldPath.split('/').at(-1)]);
  });

  it('serves admin proofs with safe headers and rejects traversal paths', async () => {
    const order = memoryOrder();
    const payment = memoryPayment(order, { status: 'pending_verification' });
    const x = await setup({ orders: [order], payments: [payment] });
    const proofPath = await x.storage.save({ buffer: VALID_PNG, originalname: 'proof.webp' });
    payment.proofPath = proofPath;
    const response = await request(x.app).get('/api/v1/admin/payments/1/proof').set('Authorization', bearer(x.admin));
    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toBe('image/webp');
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['cache-control']).toBe('private, no-store');
    expect(response.headers['content-disposition']).toBe('inline; filename="payment-proof.webp"');
    payment.proofPath = '../outside.png';
    expect((await request(x.app).get('/api/v1/admin/payments/1/proof').set('Authorization', bearer(x.admin))).body.message).toBe('payment proof not found');
  });

  it('serves an existing empty proof with Go-compatible 200 behavior', async () => {
    const order = memoryOrder();
    const payment = memoryPayment(order, { status: 'pending_verification' });
    const x = await setup({ orders: [order], payments: [payment] });
    const emptyPath = join(x.root, 'empty.png');
    await writeFile(emptyPath, Buffer.alloc(0));
    payment.proofPath = emptyPath;
    const response = await request(x.app).get('/api/v1/admin/payments/1/proof').set('Authorization', bearer(x.admin));
    expect(response.status).toBe(200);
    expect(response.body).toHaveLength(0);
  });
});

describe('admin payment verification', () => {
  it('supports admin detail and protects verification with exact admin role', async () => {
    const order = memoryOrder();
    const payment = memoryPayment(order, { status: 'pending_verification' });
    const x = await setup({ orders: [order], payments: [payment] });
    const detail = await request(x.app).get('/api/v1/admin/payments/1').set('Authorization', bearer(x.admin));
    expect(detail.status).toBe(200);
    expect(detail.body.data).toMatchObject({ id: 1, status: 'pending_verification', order_code: order.orderCode });
    expect((await request(x.app).get('/api/v1/admin/payments/nope').set('Authorization', bearer(x.admin))).body.message).toBe('invalid payment id');
    expect((await request(x.app).post('/api/v1/admin/payments/1/verify').set('Authorization', bearer(x.customer)).send({ action: 'approve' })).status).toBe(403);
    expect((await request(x.app).post('/api/v1/admin/payments/1/verify').send({ action: 'approve' })).status).toBe(401);
  });

  it('maps malformed verification JSON to the Go error message', async () => {
    const order = memoryOrder();
    const payment = memoryPayment(order, { status: 'pending_verification' });
    const x = await setup({ orders: [order], payments: [payment] });
    const response = await request(x.app)
      .post('/api/v1/admin/payments/1/verify')
      .set('Authorization', bearer(x.admin))
      .type('json')
      .send('{"action":');
    expect(response.status).toBe(400);
    expect(response.body.message).toBe('invalid verification data');
    const invalidId = await request(x.app)
      .post('/api/v1/admin/payments/nope/verify')
      .set('Authorization', bearer(x.admin))
      .send({ action: 1 });
    expect(invalidId.status).toBe(400);
    expect(invalidId.body.message).toBe('invalid payment id');
  });

  it('lists pending verification by default and validates filters and pagination', async () => {
    const order = memoryOrder();
    const pending = memoryPayment(order, { status: 'pending_verification' });
    const rejected = memoryPayment(memoryOrder({ id: 2n, userId: 1n }), { id: 2n, status: 'rejected' });
    const x = await setup({ orders: [order, ...xStateOrders(rejected)], payments: [pending, rejected] });
    const response = await request(x.app).get('/api/v1/admin/payments').set('Authorization', bearer(x.admin));
    expect(response.status).toBe(200);
    expect(response.body.data).toHaveLength(1);
    expect(response.body.data[0]).toMatchObject({ id: 1, has_proof: false, order_code: order.orderCode, order_status: 'pending', customer: { id: 1, name: 'Customer', email: 'customer1@example.com' } });
    expect((await request(x.app).get('/api/v1/admin/payments').set('Authorization', bearer(x.admin)).query({ status: 'unknown' })).body.message).toBe('invalid status filter');
    expect((await request(x.app).get('/api/v1/admin/payments').set('Authorization', bearer(x.admin)).query({ status: '' })).body.message).toBe('invalid status filter');
    expect((await request(x.app).get('/api/v1/admin/payments').set('Authorization', bearer(x.admin)).query({ page: '0' })).body.message).toBe('invalid pagination');
  });

  it('approves atomically, issues one ticket per unit, and prevents duplicate verification', async () => {
    const order = memoryOrder();
    const payment = memoryPayment(order, { status: 'pending_verification' });
    const x = await setup({ orders: [order], payments: [payment] });
    const response = await request(x.app).post('/api/v1/admin/payments/1/verify').set('Authorization', bearer(x.admin)).send({ action: 'approve' });
    expect(response.status).toBe(200);
    expect(response.body.message).toBe('payment approved');
    expect(response.body.data).toMatchObject({ status: 'verified', verified_by: 2, order_status: 'paid' });
    expect(order.status).toBe('paid');
    expect(x.state.tickets).toHaveLength(3);
    expect(new Set(x.state.tickets.map((ticket) => ticket.code)).size).toBe(3);
    expect(x.state.tickets.map((ticket) => ticket.seq)).toEqual([1, 2, 3]);
    expect(x.state.tickets.every((ticket) => ticket.status === 'valid' && /^TCK-[a-f0-9]{32}$/.test(ticket.code))).toBe(true);
    const duplicate = await request(x.app).post('/api/v1/admin/payments/1/verify').set('Authorization', bearer(x.admin)).send({ action: 'approve' });
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.message).toBe('payment is not pending verification');
    expect(x.state.tickets).toHaveLength(3);
  });

  it('restarts ticket sequence for each order item', async () => {
    const event = memoryOrder().items[0]!.event;
    const order = memoryOrder({
      totalAmount: '30.00',
      items: [
        { id: 10n, ticketCategoryId: 1n, quantity: 2, unitPrice: '10.00', subtotal: '20.00', categoryName: 'Regular', event },
        { id: 11n, ticketCategoryId: 2n, quantity: 1, unitPrice: '10.00', subtotal: '10.00', categoryName: 'VIP', event },
      ],
    });
    const payment = memoryPayment(order, { status: 'pending_verification' });
    const x = await setup({ orders: [order], payments: [payment] });
    expect((await request(x.app).post('/api/v1/admin/payments/1/verify').set('Authorization', bearer(x.admin)).send({ action: 'approve' })).status).toBe(200);
    expect(x.state.tickets.map((ticket) => [ticket.orderItemId, ticket.seq])).toEqual([[10n, 1], [10n, 2], [11n, 1]]);
  });

  it('rejects with a required reason without paying the order or issuing tickets', async () => {
    const order = memoryOrder();
    const payment = memoryPayment(order, { status: 'pending_verification' });
    const x = await setup({ orders: [order], payments: [payment] });
    expect((await request(x.app).post('/api/v1/admin/payments/1/verify').set('Authorization', bearer(x.admin)).send({ action: 'reject' })).body.message).toBe('rejection reason is required');
    const response = await request(x.app).post('/api/v1/admin/payments/1/verify').set('Authorization', bearer(x.admin)).send({ action: 'reject', rejection_reason: '  proof is unreadable  ' });
    expect(response.status).toBe(200);
    expect(response.body.message).toBe('payment rejected');
    expect(response.body.data).toMatchObject({ status: 'rejected', rejection_reason: 'proof is unreadable', verified_by: 2, order_status: 'pending' });
    expect(order.status).toBe('pending');
    expect(x.state.tickets).toHaveLength(0);
  });

  it('rejects invalid actions and malformed verification bodies', async () => {
    const order = memoryOrder();
    const payment = memoryPayment(order, { status: 'pending_verification' });
    const x = await setup({ orders: [order], payments: [payment] });
    expect((await request(x.app).post('/api/v1/admin/payments/1/verify').set('Authorization', bearer(x.admin)).send({ action: 'cancel' })).body.message).toBe('invalid verification action');
    expect((await request(x.app).post('/api/v1/admin/payments/1/verify').set('Authorization', bearer(x.admin)).send({ action: 1 })).body.message).toBe('invalid verification data');
  });

  it('rejects approval for verified, rejected, expired, non-pending, and amount-mismatched payments', async () => {
    const scenarios: Array<{ status: Payment['status']; orderStatus?: MemoryOrder['status']; expiresAt?: Date | null; amount?: string; message: string }> = [
      { status: 'verified', message: 'payment is not pending verification' },
      { status: 'rejected', message: 'payment is not pending verification' },
      { status: 'pending_verification', expiresAt: new Date(Date.now() - 1), message: 'order has expired' },
      { status: 'pending_verification', orderStatus: 'cancelled', message: 'order is not pending' },
      { status: 'pending_verification', amount: '29.00', message: 'payment amount does not match order total' },
    ];
    for (const scenario of scenarios) {
      const order = memoryOrder({ status: scenario.orderStatus ?? 'pending', expiresAt: scenario.expiresAt === undefined ? new Date(Date.now() + 900_000) : scenario.expiresAt });
      const payment = memoryPayment(order, { status: scenario.status, amount: scenario.amount ?? order.totalAmount });
      const x = await setup({ orders: [order], payments: [payment] });
      const response = await request(x.app).post('/api/v1/admin/payments/1/verify').set('Authorization', bearer(x.admin)).send({ action: 'approve' });
      expect(response.status).toBe(409);
      expect(response.body.message).toBe(scenario.message);
      expect(x.state.tickets).toHaveLength(0);
    }
  });

  it('rolls back payment, order, and partial tickets when issuance fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const order = memoryOrder();
    const payment = memoryPayment(order, { status: 'pending_verification' });
    const x = await setup({ orders: [order], payments: [payment], failTicketAfter: 1 });
    const response = await request(x.app).post('/api/v1/admin/payments/1/verify').set('Authorization', bearer(x.admin)).send({ action: 'approve' });
    expect(response.status).toBe(500);
    expect(x.state.payments[0]?.status).toBe('pending_verification');
    expect(x.state.orders[0]?.status).toBe('pending');
    expect(x.state.tickets).toHaveLength(0);
  });
});

function xStateOrders(payment: Payment): MemoryOrder[] {
  return [memoryOrder({ id: payment.orderId, userId: 1n })];
}
