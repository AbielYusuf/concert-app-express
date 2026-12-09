import QRCode from 'qrcode';
import { AppError } from '../utils/app-error.js';
import { logger } from '../utils/logger.js';
import type { PaymentStorage, ProofUpload } from './payment.storage.js';
import type { MidtransProvider, MidtransStatusResult } from './providers/midtrans-provider.js';
import type { QRISProvider } from './providers/qris-provider.js';
import type {
  Payment,
  PaymentOrder,
  PaymentPage,
  PaymentRepository,
  PaymentStatus,
  ProofUpdateResult,
  VerifyAction,
  VerifyFailure,
} from '../types/payment.types.js';

export interface BankTransferConfig {
  bankName: string;
  accountHolder: string;
  accountNumber: string;
}

export class PaymentService {
  constructor(
    private readonly repository: PaymentRepository,
    private readonly qrisProvider: QRISProvider,
    private readonly storage: PaymentStorage,
    private readonly bankTransfer: BankTransferConfig,
    private readonly now: () => Date = () => new Date(),
    private readonly midtransProvider?: MidtransProvider,
  ) {}

  methods() {
    return {
      bank_transfer: {
        available: this.bankTransfer.bankName.length > 0 && this.bankTransfer.accountHolder.length > 0 && this.bankTransfer.accountNumber.length > 0,
        bank_name: this.bankTransfer.bankName,
        account_holder: this.bankTransfer.accountHolder,
        account_number: this.bankTransfer.accountNumber,
      },
      qris: { available: this.qrisProvider.configured },
      ...(this.midtransProvider === undefined
        ? {}
        : {
            midtrans: {
              available: this.midtransProvider.configured,
              client_key: this.midtransProvider.clientKey,
              is_production: this.midtransProvider.isProduction,
            },
          }),
    };
  }

  async initiate(userId: bigint, orderId: bigint, method: unknown): Promise<Payment> {
    const order = await this.repository.getOrderForCustomer(userId, orderId);
    if (order === null) throw new AppError('order not found', 404);
    if (!this.isEligible(order)) throw new AppError('order is not eligible for payment', 409);
    if (method !== 'bank_transfer' && method !== 'qris' && method !== 'midtrans') {
      throw new AppError('invalid payment method', 400);
    }
    if (method === 'qris' && !this.qrisProvider.configured) throw new AppError('qris provider is not configured', 503);
    if (method === 'midtrans' && !this.midtransProvider?.configured) {
      throw new AppError('midtrans provider is not configured', 503);
    }

    const existing = await this.repository.getPaymentByOrderId(order.id);
    if (existing !== null && existing.status !== 'rejected') throw new AppError('payment already exists', 409);

    let providerData: { providerReference: string | null; providerQrData: string | null; providerExpiresAt: Date | null };
    if (method === 'qris') {
      providerData = await this.qrisProvider.create(order.id, order.totalAmount);
    } else if (method === 'midtrans' && this.midtransProvider) {
      const snap = await this.midtransProvider.createSnapTransaction({
        orderId: order.id,
        orderCode: order.orderCode,
        amount: order.totalAmount,
        customerName: order.customerName,
        customerEmail: order.customerEmail,
      });
      providerData = {
        providerReference: snap.providerReference,
        providerQrData: snap.redirectUrl,
        providerExpiresAt: snap.expiresAt,
      };
    } else {
      providerData = { providerReference: null, providerQrData: null, providerExpiresAt: null };
    }

    if (existing === null) {
      const created = await this.repository.createPayment(order.id, method, order.totalAmount, providerData);
      if (created === 'duplicate') throw new AppError('payment already exists', 409);
      return created;
    }

    const reinitiated = await this.repository.reinitiatePayment(existing.id, method, order.totalAmount, providerData);
    if (reinitiated === 'conflict') throw new AppError('payment is not pending verification', 409);
    return reinitiated;
  }

  async detail(userId: bigint, orderId: bigint): Promise<Payment> {
    const order = await this.repository.getOrderForCustomer(userId, orderId);
    if (order === null) throw new AppError('payment not found', 404);
    const payment = await this.repository.getPaymentByOrderId(order.id);
    if (payment === null) throw new AppError('payment not found', 404);
    return payment;
  }

  async qrPng(userId: bigint, orderId: bigint): Promise<Buffer> {
    const payment = await this.detail(userId, orderId);
    if (payment.method !== 'qris' || !payment.providerQrData) {
      throw new AppError('qris qr code is not available for this payment', 404);
    }
    return QRCode.toBuffer(payment.providerQrData, { type: 'png', width: 256, margin: 2 });
  }

  async assertProofOrderOwnership(userId: bigint, orderId: bigint): Promise<void> {
    const order = await this.repository.getOrderForCustomer(userId, orderId);
    if (order === null) throw new AppError('payment not found', 404);
  }

  async proof(userId: bigint, orderId: bigint, file: ProofUpload): Promise<Payment> {
    const order = await this.repository.getOrderForCustomer(userId, orderId);
    if (order === null) throw new AppError('payment not found', 404);
    if (!this.isEligible(order)) throw new AppError('order is not eligible for payment', 409);
    const payment = await this.repository.getPaymentByOrderId(order.id);
    if (payment === null) throw new AppError('payment not found', 404);
    if (payment.status === 'verified') throw new AppError('order is not eligible for payment', 409);

    const proofPath = await this.storage.save(file);
    let result: ProofUpdateResult;
    try {
      result = await this.repository.updateProof(payment.id, proofPath);
    } catch (error) {
      await this.deleteBestEffort(proofPath);
      throw error;
    }
    if (typeof result === 'string') {
      await this.deleteBestEffort(proofPath);
      throw this.proofUpdateError(result);
    }
    if (result.previousProofPath !== null && result.previousProofPath.length > 0 && result.previousProofPath !== proofPath) {
      await this.deleteBestEffort(result.previousProofPath);
    }
    return result.payment;
  }

  async adminList(status: PaymentStatus, page: number, perPage: number): Promise<PaymentPage & { page: number; per: number }> {
    if (page < 1 || perPage < 1) throw new AppError('invalid pagination', 400);
    const per = Math.min(perPage, 100);
    const result = await this.repository.adminList(status, per, (page - 1) * per);
    return { ...result, page, per };
  }

  async adminDetail(paymentId: bigint): Promise<Payment> {
    const payment = await this.repository.getAdmin(paymentId);
    if (payment === null) throw new AppError('payment not found', 404);
    return payment;
  }

  async adminProof(paymentId: bigint) {
    const payment = await this.repository.getAdmin(paymentId);
    if (payment === null) throw new AppError('payment not found', 404);
    if (payment.proofPath === null || payment.proofPath.length === 0) throw new AppError('payment proof not found', 404);
    try {
      return await this.storage.open(payment.proofPath);
    } catch {
      throw new AppError('payment proof not found', 404);
    }
  }

  async verify(paymentId: bigint, adminId: bigint, action: VerifyAction, rejectionReason: string | null): Promise<Payment> {
    const result = await this.repository.verify({ paymentId, adminId, action, rejectionReason });
    if (typeof result === 'string') throw this.verifyError(result);
    return result;
  }

  async syncMidtrans(userId: bigint, orderId: bigint): Promise<Payment> {
    if (!this.midtransProvider?.configured) {
      throw new AppError('midtrans provider is not configured', 503);
    }
    const payment = await this.detail(userId, orderId);
    if (payment.method !== 'midtrans' || !payment.providerReference) {
      throw new AppError('payment is not a midtrans transaction', 400);
    }
    if (payment.status === 'verified') {
      return payment;
    }
    const status = await this.midtransProvider.getTransactionStatus(payment.providerReference);
    if (status === null) {
      return payment;
    }
    return this.applyMidtransStatus(payment, status);
  }

  async handleMidtransNotification(body: unknown): Promise<{ handled: boolean; status?: PaymentStatus }> {
    if (!this.midtransProvider?.configured) {
      throw new AppError('midtrans provider is not configured', 503);
    }
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      throw new AppError('invalid midtrans notification payload', 400);
    }
    const payload = body as Record<string, unknown>;
    const orderId = typeof payload.order_id === 'string' ? payload.order_id.trim() : '';
    const statusCode = typeof payload.status_code === 'string' ? payload.status_code.trim() : '';
    const grossAmount = typeof payload.gross_amount === 'string' ? payload.gross_amount.trim() : '';
    const signatureKey = typeof payload.signature_key === 'string' ? payload.signature_key.trim() : '';
    const transactionStatus = typeof payload.transaction_status === 'string' ? payload.transaction_status.trim() : '';
    const fraudStatus = typeof payload.fraud_status === 'string' ? payload.fraud_status.trim() : undefined;

    if (!orderId || !statusCode || !grossAmount || !signatureKey || !transactionStatus) {
      throw new AppError('invalid midtrans notification payload', 400);
    }
    if (!this.midtransProvider.verifySignature(orderId, statusCode, grossAmount, signatureKey)) {
      throw new AppError('invalid midtrans signature', 403);
    }
    if (!this.repository.getPaymentByProviderReference) {
      return { handled: false };
    }
    const payment = await this.repository.getPaymentByProviderReference(orderId);
    if (payment === null) {
      return { handled: false };
    }
    const updated = await this.applyMidtransStatus(payment, {
      orderId,
      statusCode,
      transactionStatus,
      fraudStatus,
      grossAmount,
    });
    return { handled: true, status: updated.status };
  }

  private async applyMidtransStatus(payment: Payment, status: MidtransStatusResult): Promise<Payment> {
    if (!this.repository.settleProviderPayment) {
      return payment;
    }
    const tx = status.transactionStatus.toLowerCase();
    const fraud = (status.fraudStatus ?? '').toLowerCase();

    const isSettled =
      tx === 'settlement' ||
      (tx === 'capture' && fraud !== 'challenge' && fraud !== 'deny');
    const isFailed = tx === 'cancel' || tx === 'deny' || tx === 'expire' || tx === 'failure';

    if (isSettled) {
      const result = await this.repository.settleProviderPayment(payment.id, 'approve', null);
      if (typeof result === 'string') throw this.verifyError(result);
      return result;
    }
    if (isFailed) {
      const result = await this.repository.settleProviderPayment(payment.id, 'reject', `Midtrans status: ${tx}`);
      if (typeof result === 'string') throw this.verifyError(result);
      return result;
    }
    return payment;
  }

  private isEligible(order: PaymentOrder): boolean {
    return order.status === 'pending' && (order.expiresAt === null || order.expiresAt.getTime() > this.now().getTime());
  }

  private proofUpdateError(result: Exclude<ProofUpdateResult, Payment>): AppError {
    if (result === 'not_found') return new AppError('payment not found', 404);
    return new AppError('order is not eligible for payment', 409);
  }

  private verifyError(result: VerifyFailure): AppError {
    switch (result) {
      case 'not_found':
      case 'order_not_found':
        return new AppError('payment not found', 404);
      case 'not_pending_verification':
      case 'conflict':
        return new AppError('payment is not pending verification', 409);
      case 'order_not_pending':
        return new AppError('order is not pending', 409);
      case 'order_expired':
        return new AppError('order has expired', 409);
      case 'amount_mismatch':
        return new AppError('payment amount does not match order total', 409);
    }
  }

  private async deleteBestEffort(proofPath: string): Promise<void> {
    try {
      await this.storage.delete(proofPath);
    } catch (error) {
      logger.warn('proof_cleanup_failed', { error });
      return;
    }
  }
}
