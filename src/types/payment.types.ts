import type { OrderStatus } from './order.types.js';
import type { QRISPaymentData } from '../services/providers/qris-provider.js';

export type PaymentMethod = 'bank_transfer' | 'qris' | 'midtrans';
export type PaymentStatus = 'pending' | 'pending_verification' | 'verified' | 'rejected';
export type VerifyAction = 'approve' | 'reject';

export interface PaymentOrder {
  id: bigint;
  userId: bigint;
  orderCode?: string;
  customerName?: string;
  customerEmail?: string;
  totalAmount: string;
  status: OrderStatus;
  expiresAt: Date | null;
}

export interface PaymentCustomer {
  id: bigint;
  name: string;
  email: string;
}

export interface PaymentOrderSummary {
  orderCode: string;
  status: OrderStatus;
  customer: PaymentCustomer;
}

export interface Payment {
  id: bigint;
  orderId: bigint;
  method: PaymentMethod;
  amount: string;
  status: PaymentStatus;
  rejectionReason: string | null;
  verifiedBy: bigint | null;
  verifiedAt: Date | null;
  proofPath: string | null;
  providerReference: string | null;
  providerQrData: string | null;
  providerExpiresAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  order?: PaymentOrderSummary;
}

export interface VerifyPaymentInput {
  paymentId: bigint;
  adminId: bigint;
  action: VerifyAction;
  rejectionReason: string | null;
}

export type VerifyFailure =
  | 'not_found'
  | 'not_pending_verification'
  | 'order_not_found'
  | 'order_not_pending'
  | 'order_expired'
  | 'amount_mismatch'
  | 'conflict';

export interface ProofUpdateSuccess {
  payment: Payment;
  previousProofPath: string | null;
}

export type ProofUpdateResult = ProofUpdateSuccess | 'not_found' | 'verified' | 'conflict';

export interface PaymentPage {
  items: Payment[];
  total: number;
}

export interface PaymentRepository {
  getOrderForCustomer(userId: bigint, orderId: bigint): Promise<PaymentOrder | null>;
  getPaymentByOrderId(orderId: bigint): Promise<Payment | null>;
  getPaymentByProviderReference?(providerReference: string): Promise<Payment | null>;
  createPayment(orderId: bigint, method: PaymentMethod, amount: string, provider: QRISPaymentData): Promise<Payment | 'duplicate'>;
  reinitiatePayment(paymentId: bigint, method: PaymentMethod, amount: string, provider: QRISPaymentData): Promise<Payment | 'conflict'>;
  updateProof(paymentId: bigint, proofPath: string): Promise<ProofUpdateResult>;
  adminList(status: PaymentStatus, limit: number, offset: number): Promise<PaymentPage>;
  getAdmin(paymentId: bigint): Promise<Payment | null>;
  verify(input: VerifyPaymentInput): Promise<Payment | VerifyFailure>;
  settleProviderPayment?(paymentId: bigint, action: VerifyAction, rejectionReason: string | null): Promise<Payment | VerifyFailure>;
}

export function decimalString(value: string): string {
  return value.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
}

export function decimalCents(value: string): bigint | null {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(value);
  if (match === null) return null;
  return BigInt(match[1] ?? '0') * 100n + BigInt((match[2] ?? '').padEnd(2, '0'));
}

export function customerPayment(payment: Payment) {
  return {
    id: Number(payment.id),
    order_id: Number(payment.orderId),
    method: payment.method,
    amount: decimalString(payment.amount),
    status: payment.status,
    rejection_reason: payment.rejectionReason,
    provider_reference: payment.providerReference,
    snap_redirect_url: payment.method === 'midtrans' ? payment.providerQrData : null,
    provider_expires_at: payment.providerExpiresAt,
    created_at: payment.createdAt,
  };
}

export function adminPayment(payment: Payment) {
  return {
    id: Number(payment.id),
    order_id: Number(payment.orderId),
    method: payment.method,
    amount: decimalString(payment.amount),
    status: payment.status,
    rejection_reason: payment.rejectionReason,
    verified_by: payment.verifiedBy === null ? null : Number(payment.verifiedBy),
    verified_at: payment.verifiedAt,
    has_proof: payment.proofPath !== null && payment.proofPath.length > 0,
    created_at: payment.createdAt,
    updated_at: payment.updatedAt,
    ...(payment.order === undefined
      ? {}
      : {
          order_code: payment.order.orderCode,
          order_status: payment.order.status,
          customer: {
            id: Number(payment.order.customer.id),
            name: payment.order.customer.name,
            email: payment.order.customer.email,
          },
        }),
  };
}
