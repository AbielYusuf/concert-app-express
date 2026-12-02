import { AppError } from '../../utils/app-error.js';
import type { QRISPaymentData, QRISProvider } from './qris-provider.js';

export class UnconfiguredQRISProvider implements QRISProvider {
  readonly configured = false;

  async create(_orderId: bigint, _amount: string): Promise<QRISPaymentData> {
    throw new AppError('qris provider is not configured', 503);
  }
}
