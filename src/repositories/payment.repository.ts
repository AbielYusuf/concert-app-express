import { isDuplicateEntryError, withTransaction, type MysqlClient, type MysqlExecutor, type ResultSetHeader, type RowDataPacket } from '../config/mysql.js';
import type { TicketIssuer } from '../types/ticket.types.js';
import type { OrderStatus } from '../types/order.types.js';
import type { QRISPaymentData } from '../services/providers/qris-provider.js';
import {
  decimalCents,
  type Payment,
  type PaymentMethod,
  type PaymentOrder,
  type PaymentPage,
  type PaymentRepository,
  type PaymentStatus,
  type ProofUpdateResult,
  type VerifyFailure,
  type VerifyPaymentInput,
} from '../types/payment.types.js';

class VerificationConflictError extends Error {}

interface PaymentRow extends RowDataPacket {
  id: number | bigint;
  order_id: number | bigint;
  method: PaymentMethod;
  amount: string;
  status: PaymentStatus;
  rejection_reason: string | null;
  verified_by: number | bigint | null;
  verified_at: Date | null;
  proof_path: string | null;
  provider_reference: string | null;
  provider_qr_data: string | null;
  provider_expires_at: Date | null;
  created_at: Date;
  updated_at: Date;
  order_code?: string;
  order_status?: string;
  order_user_id?: number | bigint;
  customer_id?: number | bigint | null;
  customer_name?: string | null;
  customer_email?: string | null;
  customer_deleted_at?: Date | null;
}

function mapPayment(row: PaymentRow, includeOrder = false): Payment {
  const payment: Payment = {
    id: BigInt(row.id),
    orderId: BigInt(row.order_id),
    method: row.method,
    amount: String(row.amount),
    status: row.status,
    rejectionReason: row.rejection_reason ?? null,
    verifiedBy: row.verified_by === null || row.verified_by === undefined ? null : BigInt(row.verified_by),
    verifiedAt: row.verified_at ?? null,
    proofPath: row.proof_path ?? null,
    providerReference: row.provider_reference ?? null,
    providerQrData: row.provider_qr_data ?? null,
    providerExpiresAt: row.provider_expires_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
  if (includeOrder && row.order_code !== undefined && row.order_status !== undefined) {
    const activeCustomer = row.customer_id !== null && row.customer_id !== undefined && row.customer_deleted_at === null;
    payment.order = {
      orderCode: row.order_code,
      status: row.order_status as OrderStatus,
      customer: {
        id: BigInt(row.order_user_id ?? row.customer_id ?? 0),
        name: activeCustomer ? (row.customer_name ?? '') : '',
        email: activeCustomer ? (row.customer_email ?? '') : '',
      },
    };
  }
  return payment;
}

const basePaymentSelect = `
  SELECT id, order_id, method, amount, status, rejection_reason, verified_by, verified_at,
         proof_path, provider_reference, provider_qr_data, provider_expires_at, created_at, updated_at
  FROM payments
`;

const adminPaymentSelect = `
  SELECT p.id, p.order_id, p.method, p.amount, p.status, p.rejection_reason, p.verified_by, p.verified_at,
         p.proof_path, p.provider_reference, p.provider_qr_data, p.provider_expires_at, p.created_at, p.updated_at,
         o.order_code, o.status AS order_status, o.user_id AS order_user_id,
         u.id AS customer_id, u.name AS customer_name, u.email AS customer_email, u.deleted_at AS customer_deleted_at
  FROM payments p
  JOIN orders o ON o.id = p.order_id
  LEFT JOIN users u ON u.id = o.user_id
`;

async function getAdminPaymentRow(db: MysqlExecutor, paymentId: bigint): Promise<Payment | null> {
  const [rows] = await db.query<PaymentRow[]>(`${adminPaymentSelect} WHERE p.id = ? LIMIT 1`, [paymentId.toString()]);
  return rows[0] === undefined ? null : mapPayment(rows[0], true);
}

export class MysqlPaymentRepository implements PaymentRepository {
  constructor(
    private readonly db: MysqlClient,
    private readonly ticketIssuer: TicketIssuer,
  ) {}

  async getOrderForCustomer(userId: bigint, orderId: bigint): Promise<PaymentOrder | null> {
    const [rows] = await this.db.query<
      Array<
        RowDataPacket & {
          id: number | bigint;
          user_id: number | bigint;
          order_code: string;
          total_amount: string;
          status: string;
          expires_at: Date | null;
          customer_name: string | null;
          customer_email: string | null;
        }
      >
    >(
      `SELECT o.id, o.user_id, o.order_code, o.total_amount, o.status, o.expires_at,
              u.name AS customer_name, u.email AS customer_email
       FROM orders o
       LEFT JOIN users u ON u.id = o.user_id
       WHERE o.id = ? AND o.user_id = ? LIMIT 1`,
      [orderId.toString(), userId.toString()],
    );
    const order = rows[0];
    return order === undefined
      ? null
      : {
          id: BigInt(order.id),
          userId: BigInt(order.user_id),
          orderCode: order.order_code,
          ...(order.customer_name ? { customerName: order.customer_name } : {}),
          ...(order.customer_email ? { customerEmail: order.customer_email } : {}),
          totalAmount: String(order.total_amount),
          status: order.status as OrderStatus,
          expiresAt: order.expires_at,
        };
  }

  async getPaymentByOrderId(orderId: bigint): Promise<Payment | null> {
    const [rows] = await this.db.query<PaymentRow[]>(
      `${basePaymentSelect} WHERE order_id = ? LIMIT 1`,
      [orderId.toString()],
    );
    return rows[0] === undefined ? null : mapPayment(rows[0]);
  }

  async getPaymentByProviderReference(providerReference: string): Promise<Payment | null> {
    const [rows] = await this.db.query<PaymentRow[]>(
      `${basePaymentSelect} WHERE provider_reference = ? LIMIT 1`,
      [providerReference],
    );
    return rows[0] === undefined ? null : mapPayment(rows[0]);
  }

  async createPayment(orderId: bigint, method: PaymentMethod, amount: string, provider: QRISPaymentData): Promise<Payment | 'duplicate'> {
    const now = new Date();
    try {
      const [result] = await this.db.execute<ResultSetHeader>(
        `INSERT INTO payments (
          order_id, method, amount, status, rejection_reason, verified_by, verified_at,
          proof_path, provider_reference, provider_qr_data, provider_expires_at, created_at, updated_at
        ) VALUES (?, ?, ?, 'pending', NULL, NULL, NULL, NULL, ?, ?, ?, ?, ?)`,
        [
          orderId.toString(),
          method,
          amount,
          provider.providerReference,
          provider.providerQrData,
          provider.providerExpiresAt,
          now,
          now,
        ],
      );
      const [rows] = await this.db.query<PaymentRow[]>(`${basePaymentSelect} WHERE id = ? LIMIT 1`, [String(result.insertId)]);
      if (rows[0] === undefined) throw new Error('created payment not found');
      return mapPayment(rows[0]);
    } catch (error) {
      if (isDuplicateEntryError(error)) {
        const message = error instanceof Error ? error.message : '';
        if (message.includes('order_id') || message.includes('uq_payments_order_id')) {
          return 'duplicate';
        }
      }
      throw error;
    }
  }

  async reinitiatePayment(paymentId: bigint, method: PaymentMethod, amount: string, provider: QRISPaymentData): Promise<Payment | 'conflict'> {
    return withTransaction(this.db, async (tx) => {
      const [result] = await tx.execute<ResultSetHeader>(
        `UPDATE payments
         SET method = ?, amount = ?, status = 'pending', rejection_reason = NULL,
             verified_by = NULL, verified_at = NULL, provider_reference = ?,
             provider_qr_data = ?, provider_expires_at = ?, updated_at = ?
         WHERE id = ? AND status = 'rejected'`,
        [method, amount, provider.providerReference, provider.providerQrData, provider.providerExpiresAt, new Date(), paymentId.toString()],
      );
      if (result.affectedRows !== 1) return 'conflict';
      const [rows] = await tx.query<PaymentRow[]>(`${basePaymentSelect} WHERE id = ? LIMIT 1`, [paymentId.toString()]);
      return rows[0] === undefined ? 'conflict' : mapPayment(rows[0]);
    });
  }

  async updateProof(paymentId: bigint, proofPath: string): Promise<ProofUpdateResult> {
    return withTransaction(this.db, async (tx) => {
      const [locked] = await tx.query<Array<RowDataPacket & { status: string; proof_path: string | null }>>(
        'SELECT status, proof_path FROM payments WHERE id = ? LIMIT 1 FOR UPDATE',
        [paymentId.toString()],
      );
      const current = locked[0];
      if (current === undefined) return 'not_found';
      if (current.status === 'verified') return 'verified';

      const [result] = await tx.execute<ResultSetHeader>(
        `UPDATE payments
         SET proof_path = ?, status = 'pending_verification', rejection_reason = NULL,
             verified_by = NULL, verified_at = NULL, updated_at = ?
         WHERE id = ? AND status <> 'verified'`,
        [proofPath, new Date(), paymentId.toString()],
      );
      const [rows] = await tx.query<PaymentRow[]>(`${basePaymentSelect} WHERE id = ? LIMIT 1`, [paymentId.toString()]);
      if (rows[0] === undefined) return 'not_found';
      if (result.affectedRows !== 1) return 'conflict';
      return { payment: mapPayment(rows[0]), previousProofPath: current.proof_path };
    });
  }

  async adminList(status: PaymentStatus, limit: number, offset: number): Promise<PaymentPage> {
    const [[rows], [totals]] = await Promise.all([
      this.db.query<PaymentRow[]>(
        `${adminPaymentSelect} WHERE p.status = ? ORDER BY p.created_at DESC LIMIT ? OFFSET ?`,
        [status, limit, offset],
      ),
      this.db.query<Array<RowDataPacket & { total: number | bigint }>>(
        'SELECT COUNT(*) AS total FROM payments WHERE status = ?',
        [status],
      ),
    ]);
    return { items: rows.map((row) => mapPayment(row, true)), total: Number(totals[0]?.total ?? 0) };
  }

  async getAdmin(paymentId: bigint): Promise<Payment | null> {
    return getAdminPaymentRow(this.db, paymentId);
  }

  async verify(input: VerifyPaymentInput): Promise<Payment | VerifyFailure> {
    try {
      return await withTransaction(this.db, async (tx): Promise<Payment | VerifyFailure> => {
        const [payments] = await tx.query<Array<RowDataPacket & { id: number | bigint; order_id: number | bigint; amount: string; status: string }>>(
          'SELECT id, order_id, amount, status FROM payments WHERE id = ? LIMIT 1 FOR UPDATE',
          [input.paymentId.toString()],
        );
        const lockedPayment = payments[0];
        if (lockedPayment === undefined) return 'not_found';
        if (lockedPayment.status !== 'pending_verification') return 'not_pending_verification';

        const [orders] = await tx.query<Array<RowDataPacket & { id: number | bigint; status: string; total_amount: string; expires_at: Date | null }>>(
          'SELECT id, status, total_amount, expires_at FROM orders WHERE id = ? LIMIT 1 FOR UPDATE',
          [String(lockedPayment.order_id)],
        );
        const lockedOrder = orders[0];
        if (lockedOrder === undefined) return 'order_not_found';
        if (lockedOrder.status !== 'pending') return 'order_not_pending';
        const expiresAt = lockedOrder.expires_at === null ? null : new Date(lockedOrder.expires_at);
        const now = new Date();
        if (expiresAt !== null && expiresAt.getTime() <= now.getTime()) return 'order_expired';

        if (input.action === 'approve') {
          const paymentCents = decimalCents(String(lockedPayment.amount));
          const orderCents = decimalCents(String(lockedOrder.total_amount));
          if (paymentCents === null || orderCents === null || paymentCents !== orderCents) return 'amount_mismatch';
        }

        const [paymentUpdate] = await tx.execute<ResultSetHeader>(
          `UPDATE payments
           SET status = ?, verified_by = ?, verified_at = ?, rejection_reason = ?, updated_at = ?
           WHERE id = ? AND status = 'pending_verification'`,
          [
            input.action === 'approve' ? 'verified' : 'rejected',
            input.adminId.toString(),
            now,
            input.action === 'reject' ? input.rejectionReason : null,
            now,
            input.paymentId.toString(),
          ],
        );
        if (paymentUpdate.affectedRows !== 1) throw new VerificationConflictError();

        if (input.action === 'approve') {
          const [orderUpdate] = await tx.execute<ResultSetHeader>(
            "UPDATE orders SET status = 'paid', updated_at = ? WHERE id = ? AND status = 'pending'",
            [now, String(lockedPayment.order_id)],
          );
          if (orderUpdate.affectedRows !== 1) throw new VerificationConflictError();
          await this.ticketIssuer.issueWithinTransaction(BigInt(lockedPayment.order_id), tx);
        }

        const payment = await getAdminPaymentRow(tx, input.paymentId);
        if (payment === null) throw new VerificationConflictError();
        return payment;
      }, 'REPEATABLE READ');
    } catch (error) {
      if (error instanceof VerificationConflictError) return 'conflict';
      throw error;
    }
  }

  async settleProviderPayment(paymentId: bigint, action: 'approve' | 'reject', rejectionReason: string | null): Promise<Payment | VerifyFailure> {
    try {
      return await withTransaction(this.db, async (tx): Promise<Payment | VerifyFailure> => {
        const [payments] = await tx.query<Array<RowDataPacket & { id: number | bigint; order_id: number | bigint; amount: string; status: string }>>(
          'SELECT id, order_id, amount, status FROM payments WHERE id = ? LIMIT 1 FOR UPDATE',
          [paymentId.toString()],
        );
        const lockedPayment = payments[0];
        if (lockedPayment === undefined) return 'not_found';

        // Idempotent: already verified
        if (lockedPayment.status === 'verified') {
          const [existing] = await tx.query<PaymentRow[]>(`${basePaymentSelect} WHERE id = ? LIMIT 1`, [paymentId.toString()]);
          return existing[0] === undefined ? 'not_found' : mapPayment(existing[0]);
        }

        const [orders] = await tx.query<Array<RowDataPacket & { id: number | bigint; status: string; total_amount: string }>>(
          'SELECT id, status, total_amount FROM orders WHERE id = ? LIMIT 1 FOR UPDATE',
          [String(lockedPayment.order_id)],
        );
        const lockedOrder = orders[0];
        if (lockedOrder === undefined) return 'order_not_found';

        const now = new Date();
        if (action === 'approve') {
          if (lockedOrder.status !== 'pending' && lockedOrder.status !== 'paid') return 'order_not_pending';
          const paymentCents = decimalCents(String(lockedPayment.amount));
          const orderCents = decimalCents(String(lockedOrder.total_amount));
          if (paymentCents === null || orderCents === null || paymentCents !== orderCents) return 'amount_mismatch';

          await tx.execute<ResultSetHeader>(
            `UPDATE payments
             SET status = 'verified', verified_by = NULL, verified_at = ?, rejection_reason = NULL, updated_at = ?
             WHERE id = ?`,
            [now, now, paymentId.toString()],
          );

          if (lockedOrder.status === 'pending') {
            await tx.execute<ResultSetHeader>(
              "UPDATE orders SET status = 'paid', updated_at = ? WHERE id = ? AND status = 'pending'",
              [now, String(lockedPayment.order_id)],
            );
            await this.ticketIssuer.issueWithinTransaction(BigInt(lockedPayment.order_id), tx);
          }
        } else {
          await tx.execute<ResultSetHeader>(
            `UPDATE payments
             SET status = 'rejected', rejection_reason = ?, updated_at = ?
             WHERE id = ? AND status <> 'verified'`,
            [rejectionReason, now, paymentId.toString()],
          );
        }

        const [updated] = await tx.query<PaymentRow[]>(`${basePaymentSelect} WHERE id = ? LIMIT 1`, [paymentId.toString()]);
        if (updated[0] === undefined) throw new VerificationConflictError();
        return mapPayment(updated[0]);
      }, 'REPEATABLE READ');
    } catch (error) {
      if (error instanceof VerificationConflictError) return 'conflict';
      throw error;
    }
  }
}
