import { randomBytes } from 'node:crypto';
import type { QRISPaymentData, QRISProvider } from './qris-provider.js';

export class StaticQRISProvider implements QRISProvider {
  readonly configured = true;

  constructor(private readonly ttlMs: number = 15 * 60_000) {}

  async create(orderId: bigint, amount: string): Promise<QRISPaymentData> {
    const suffix = randomBytes(4).toString('hex').toUpperCase();
    const reference = `QRIS-${orderId.toString()}-${suffix}`;
    const qrPayload = `ZFEST-QRIS|REF=${reference}|ORDER=${orderId.toString()}|AMOUNT=${amount}`;
    return {
      providerReference: reference,
      providerQrData: qrPayload,
      providerExpiresAt: new Date(Date.now() + this.ttlMs),
    };
  }
}
