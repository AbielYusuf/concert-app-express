import { AppError } from './app-error.js';
import type { PaymentStatus, VerifyAction } from '../types/payment.types.js';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function parsePaymentInitiation(body: unknown): string | null | undefined {
  if (!isRecord(body) || (body.method !== undefined && body.method !== null && typeof body.method !== 'string')) {
    throw new AppError('invalid payment data', 400);
  }
  return typeof body.method === 'string' ? body.method : body.method === null ? null : undefined;
}

export function parseVerification(body: unknown): { action: VerifyAction; rejectionReason: string | null } {
  if (!isRecord(body) || (body.action !== undefined && typeof body.action !== 'string')) {
    throw new AppError('invalid verification data', 400);
  }
  if (body.action !== 'approve' && body.action !== 'reject') {
    throw new AppError('invalid verification action', 400);
  }
  if (body.action === 'approve') return { action: 'approve', rejectionReason: null };
  if (body.rejection_reason !== undefined && typeof body.rejection_reason !== 'string') {
    throw new AppError('invalid verification data', 400);
  }
  const rejectionReason = typeof body.rejection_reason === 'string' ? body.rejection_reason.trim() : '';
  if (rejectionReason.length === 0) throw new AppError('rejection reason is required', 400);
  return { action: 'reject', rejectionReason };
}

export function parsePaymentStatus(value: unknown): PaymentStatus {
  const status = value === undefined ? 'pending_verification' : value;
  if (status === 'pending' || status === 'pending_verification' || status === 'verified' || status === 'rejected') {
    return status;
  }
  throw new AppError('invalid status filter', 400);
}
