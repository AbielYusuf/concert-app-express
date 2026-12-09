import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { HttpMidtransProvider } from '../src/services/providers/midtrans-provider.js';

describe('HttpMidtransProvider', () => {
  it('verifies valid SHA-512 webhook signatures and rejects tampered ones', () => {
    const provider = new HttpMidtransProvider({
      serverKey: 'SB-Mid-server-test-key',
      clientKey: 'SB-Mid-client-test-key',
      isProduction: false,
    });
    const orderId = 'ORD-1-ABC';
    const statusCode = '200';
    const grossAmount = '150000.00';
    const validSig = createHash('sha512')
      .update(`${orderId}${statusCode}${grossAmount}SB-Mid-server-test-key`)
      .digest('hex');

    expect(provider.configured).toBe(true);
    expect(provider.verifySignature(orderId, statusCode, grossAmount, validSig)).toBe(true);
    expect(provider.verifySignature(orderId, statusCode, '999999.00', validSig)).toBe(false);
    expect(provider.verifySignature(orderId, statusCode, grossAmount, 'bad-signature')).toBe(false);
  });

  it('creates a sandbox Snap transaction with Basic Auth and integer gross_amount', async () => {
    const mockFetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          token: 'snap-token-123',
          redirect_url: 'https://app.sandbox.midtrans.com/snap/v4/redirection/snap-token-123',
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const provider = new HttpMidtransProvider({
      serverKey: 'SB-Mid-server-secret',
      clientKey: 'SB-Mid-client-public',
      isProduction: false,
      fetchImpl: mockFetch,
    });

    const result = await provider.createSnapTransaction({
      orderId: 42n,
      orderCode: 'ORD-42',
      amount: '250000.00',
      customerName: 'Budi',
      customerEmail: 'budi@example.com',
    });

    expect(result.token).toBe('snap-token-123');
    expect(result.redirectUrl).toBe('https://app.sandbox.midtrans.com/snap/v4/redirection/snap-token-123');
    expect(result.providerReference.startsWith('ORD-42-')).toBe(true);

    expect(mockFetch).toHaveBeenCalledTimes(1);
    const [url, init] = mockFetch.mock.calls[0]!;
    expect(url).toBe('https://app.sandbox.midtrans.com/snap/v1/transactions');
    expect((init?.headers as Record<string, string>).Authorization).toBe(
      `Basic ${Buffer.from('SB-Mid-server-secret:').toString('base64')}`,
    );
    const parsedBody = JSON.parse(String(init?.body)) as {
      transaction_details: { order_id: string; gross_amount: number };
      customer_details: { first_name: string; email: string };
    };
    expect(parsedBody.transaction_details.gross_amount).toBe(250000);
    expect(parsedBody.customer_details).toEqual({ first_name: 'Budi', email: 'budi@example.com' });
  });

  it('fetches transaction status and returns null on 404', async () => {
    const mockFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            status_code: '200',
            order_id: 'ORD-42-XYZ',
            transaction_status: 'settlement',
            fraud_status: 'accept',
            gross_amount: '250000.00',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ status_code: '404' }), {
          status: 404,
          headers: { 'Content-Type': 'application/json' },
        }),
      );

    const provider = new HttpMidtransProvider({
      serverKey: 'SB-Mid-server-secret',
      clientKey: 'SB-Mid-client-public',
      isProduction: false,
      fetchImpl: mockFetch,
    });

    const settled = await provider.getTransactionStatus('ORD-42-XYZ');
    expect(settled).toEqual({
      orderId: 'ORD-42-XYZ',
      statusCode: '200',
      transactionStatus: 'settlement',
      fraudStatus: 'accept',
      grossAmount: '250000.00',
    });

    const notFound = await provider.getTransactionStatus('ORD-MISSING');
    expect(notFound).toBeNull();
  });
});
