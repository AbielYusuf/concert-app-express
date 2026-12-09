export type OrderStatus = 'pending' | 'paid' | 'cancelled' | 'expired';
export type OrderItem = { id: bigint; ticketCategoryId: bigint; quantity: number; unitPrice: string; subtotal: string; seatLabels?: string[]; categoryName?: string; eventId?: bigint; eventTitle?: string };
export type OrderPayment = { method: 'bank_transfer' | 'qris' | 'midtrans'; amount: string; status: 'pending' | 'pending_verification' | 'verified' | 'rejected'; verifiedBy: bigint | null; verifiedAt: Date | null; rejectionReason: string | null };
export type Order = { id: bigint; orderCode: string; userId: bigint; totalAmount: string; status: OrderStatus; expiresAt: Date | null; createdAt: Date; items: OrderItem[]; customer?: { id: bigint; name: string; email: string }; event?: { id: bigint; title: string }; payment?: OrderPayment };
export type CreateItem = { categoryId: bigint; quantity: number; unitPrice: string; subtotal: string; seatLabels?: string[] };

export interface OrderRepository {
  create(userId: bigint, eventId: bigint, items: CreateItem[], ttlMs: number): Promise<Order | 'invalid_event' | 'invalid_category' | 'insufficient_quota' | 'seat_unavailable'>;
  list(userId: bigint, limit: number, offset: number): Promise<{ items: Order[]; total: number }>;
  get(userId: bigint, id: bigint): Promise<Order | null>;
  adminList(status: string, eventId: bigint | null, q: string, limit: number, offset: number): Promise<{ items: Order[]; total: number }>;
  adminGet(id: bigint): Promise<Order | null>;
}

export const id = (value: string) => /^\d+$/.test(value) && BigInt(value) > 0n && BigInt(value) <= 18_446_744_073_709_551_615n ? BigInt(value) : null;

function decimalString(value: string): string {
  return value.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
}

export function publicOrder(order: Order) {
  return {
    id: Number(order.id),
    order_code: order.orderCode,
    total_amount: decimalString(order.totalAmount),
    status: order.status,
    expires_at: order.expiresAt,
    items: order.items.map((item) => ({
      id: Number(item.id),
      ticket_category_id: Number(item.ticketCategoryId),
      quantity: item.quantity,
      unit_price: decimalString(item.unitPrice),
      subtotal: decimalString(item.subtotal),
      ...(item.seatLabels && item.seatLabels.length > 0 ? { seat_labels: item.seatLabels } : {}),
    })),
    created_at: order.createdAt,
  };
}

export function adminOrder(order: Order, withPayment = false) {
  return {
    id: Number(order.id),
    order_code: order.orderCode,
    customer: order.customer ? { id: Number(order.customer.id), name: order.customer.name, email: order.customer.email } : { id: 0, name: '', email: '' },
    event: order.event ? { id: Number(order.event.id), title: order.event.title } : null,
    items: order.items.map((item) => ({
      id: Number(item.id),
      ticket_category_id: Number(item.ticketCategoryId),
      category_name: item.categoryName,
      quantity: item.quantity,
      unit_price: decimalString(item.unitPrice),
      subtotal: decimalString(item.subtotal),
      ...(item.seatLabels && item.seatLabels.length > 0 ? { seat_labels: item.seatLabels } : {}),
    })),
    total_amount: decimalString(order.totalAmount),
    status: order.status,
    expires_at: order.expiresAt,
    created_at: order.createdAt,
    ...(withPayment && order.payment !== undefined ? {
      payment: {
        method: order.payment.method,
        amount: decimalString(order.payment.amount),
        status: order.payment.status,
        verified_by: order.payment.verifiedBy === null ? null : Number(order.payment.verifiedBy),
        verified_at: order.payment.verifiedAt,
        rejection_reason: order.payment.rejectionReason,
      },
    } : {}),
  };
}
