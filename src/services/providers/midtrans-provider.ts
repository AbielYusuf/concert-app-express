import { createHash, timingSafeEqual } from 'node:crypto';
import { AppError } from '../../utils/app-error.js';

export interface MidtransSnapInput {
  orderId: bigint;
  orderCode?: string | undefined;
  amount: string;
  customerName?: string | undefined;
  customerEmail?: string | undefined;
}

export interface MidtransSnapResult {
  providerReference: string;
  token: string;
  redirectUrl: string;
  expiresAt: Date;
}

export interface MidtransStatusResult {
  orderId: string;
  statusCode: string;
  transactionStatus: string;
  fraudStatus?: string | undefined;
  grossAmount?: string | undefined;
}

export interface MidtransProvider {
  readonly configured: boolean;
  readonly clientKey: string;
  readonly isProduction: boolean;
  createSnapTransaction(input: MidtransSnapInput): Promise<MidtransSnapResult>;
  getTransactionStatus(providerReference: string): Promise<MidtransStatusResult | null>;
  verifySignature(orderId: string, statusCode: string, grossAmount: string, signatureKey: string): boolean;
}

export interface MidtransProviderOptions {
  serverKey: string;
  clientKey: string;
  isProduction: boolean;
  ttlMs?: number;
  fetchImpl?: typeof fetch;
}

export class HttpMidtransProvider implements MidtransProvider {
  readonly configured: boolean;
  readonly clientKey: string;
  readonly isProduction: boolean;
  private readonly serverKey: string;
  private readonly ttlMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: MidtransProviderOptions) {
    this.serverKey = options.serverKey.trim();
    this.clientKey = options.clientKey.trim();
    this.isProduction = options.isProduction;
    this.ttlMs = options.ttlMs ?? 15 * 60_000;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.configured = this.serverKey.length > 0;
  }

  private authHeader(): string {
    return `Basic ${Buffer.from(`${this.serverKey}:`).toString('base64')}`;
  }

  private snapBaseUrl(): string {
    return this.isProduction ? 'https://app.midtrans.com' : 'https://app.sandbox.midtrans.com';
  }

  private apiBaseUrl(): string {
    return this.isProduction ? 'https://api.midtrans.com' : 'https://api.sandbox.midtrans.com';
  }

  async createSnapTransaction(input: MidtransSnapInput): Promise<MidtransSnapResult> {
    if (!this.configured) {
      throw new AppError('midtrans provider is not configured', 503);
    }

    const grossAmount = Math.round(Number(input.amount));
    if (!Number.isFinite(grossAmount) || grossAmount <= 0) {
      throw new AppError('invalid payment amount for midtrans', 400);
    }

    const suffix = Date.now().toString(36).toUpperCase();
    const baseCode = (input.orderCode ?? `ORD-${input.orderId.toString()}`).replace(/[^A-Za-z0-9_-]/g, '');
    const providerReference = `${baseCode.slice(0, 32)}-${suffix}`;

    const body: Record<string, unknown> = {
      transaction_details: {
        order_id: providerReference,
        gross_amount: grossAmount,
      },
    };
    if (input.customerName || input.customerEmail) {
      body.customer_details = {
        ...(input.customerName ? { first_name: input.customerName } : {}),
        ...(input.customerEmail ? { email: input.customerEmail } : {}),
      };
    }

    let response: Response;
    try {
      response = await this.fetchImpl(`${this.snapBaseUrl()}/snap/v1/transactions`, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          Authorization: this.authHeader(),
        },
        body: JSON.stringify(body),
      });
    } catch {
      throw new AppError('unable to reach midtrans snap api', 502);
    }

    const payload = (await response.json().catch(() => null)) as {
      token?: string;
      redirect_url?: string;
      error_messages?: string[];
    } | null;

    if (!response.ok || !payload?.token || !payload?.redirect_url) {
      const detail = payload?.error_messages?.join('; ') || `Midtrans HTTP ${response.status}`;
      throw new AppError(`midtrans snap failed: ${detail}`, 502);
    }

    return {
      providerReference,
      token: payload.token,
      redirectUrl: payload.redirect_url,
      expiresAt: new Date(Date.now() + this.ttlMs),
    };
  }

  async getTransactionStatus(providerReference: string): Promise<MidtransStatusResult | null> {
    if (!this.configured) {
      throw new AppError('midtrans provider is not configured', 503);
    }

    let response: Response;
    try {
      response = await this.fetchImpl(
        `${this.apiBaseUrl()}/v2/${encodeURIComponent(providerReference)}/status`,
        {
          method: 'GET',
          headers: {
            Accept: 'application/json',
            Authorization: this.authHeader(),
          },
        },
      );
    } catch {
      throw new AppError('unable to reach midtrans status api', 502);
    }

    const payload = (await response.json().catch(() => null)) as {
      status_code?: string;
      order_id?: string;
      transaction_status?: string;
      fraud_status?: string;
      gross_amount?: string;
    } | null;

    if (response.status === 404 || payload?.status_code === '404') {
      return null;
    }

    if (!response.ok || !payload?.transaction_status) {
      throw new AppError(`midtrans status check failed (HTTP ${response.status})`, 502);
    }

    return {
      orderId: payload.order_id ?? providerReference,
      statusCode: payload.status_code ?? String(response.status),
      transactionStatus: payload.transaction_status,
      fraudStatus: payload.fraud_status,
      grossAmount: payload.gross_amount,
    };
  }

  verifySignature(orderId: string, statusCode: string, grossAmount: string, signatureKey: string): boolean {
    if (!this.configured || !signatureKey) return false;
    const expectedHex = createHash('sha512')
      .update(`${orderId}${statusCode}${grossAmount}${this.serverKey}`)
      .digest('hex');
    const a = Buffer.from(expectedHex, 'utf8');
    const b = Buffer.from(signatureKey.trim().toLowerCase(), 'utf8');
    if (a.length !== b.length) return false;
    return timingSafeEqual(a, b);
  }
}
