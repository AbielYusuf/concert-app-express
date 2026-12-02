import { decimalCents, type Payment, type PaymentMethod, type PaymentOrder, type PaymentPage, type PaymentRepository, type PaymentStatus, type ProofUpdateResult, type VerifyFailure, type VerifyPaymentInput } from '../../src/types/payment.types.js';
import type { QRISPaymentData } from '../../src/services/providers/qris-provider.js';
import { generateTicketCode } from '../../src/services/ticket.issuance.js';
import type { Ticket, TicketEvent, TicketIssuer, TicketPage, TicketRepository } from '../../src/types/ticket.types.js';

export interface MemoryOrderItem {
  id: bigint;
  ticketCategoryId: bigint;
  quantity: number;
  unitPrice: string;
  subtotal: string;
  categoryName: string;
  event: TicketEvent;
}

export interface MemoryOrder extends PaymentOrder {
  orderCode: string;
  customer: { id: bigint; name: string; email: string };
  items: MemoryOrderItem[];
}

export interface MemoryTicket extends Ticket {
  userId: bigint;
  orderItemId: bigint;
  seq: number;
  updatedAt: Date;
}

export interface MemoryState {
  orders: MemoryOrder[];
  payments: Payment[];
  tickets: MemoryTicket[];
}

const defaultEvent: TicketEvent = {
  id: 1n,
  title: 'Concert',
  eventDate: new Date('2027-01-01T00:00:00.000Z'),
  location: 'Jakarta',
};

export function memoryOrder(overrides: Partial<MemoryOrder> = {}): MemoryOrder {
  const id = overrides.id ?? 1n;
  const userId = overrides.userId ?? 1n;
  const quantity = overrides.items?.[0]?.quantity ?? 3;
  const totalAmount = overrides.totalAmount ?? `${quantity * 10}.00`;
  return {
    id,
    userId,
    orderCode: overrides.orderCode ?? `ORD-${id.toString().padStart(16, '0')}`,
    totalAmount,
    status: overrides.status ?? 'pending',
    expiresAt: overrides.expiresAt === undefined ? new Date(Date.now() + 900_000) : overrides.expiresAt,
    customer: overrides.customer ?? { id: userId, name: 'Customer', email: `customer${userId}@example.com` },
    items: overrides.items ?? [{
      id: 1n,
      ticketCategoryId: 1n,
      quantity,
      unitPrice: '10.00',
      subtotal: `${quantity * 10}.00`,
      categoryName: 'Regular',
      event: defaultEvent,
    }],
  };
}

export function memoryPayment(order: MemoryOrder, overrides: Partial<Payment> = {}): Payment {
  const now = new Date();
  return {
    id: overrides.id ?? 1n,
    orderId: order.id,
    method: overrides.method ?? 'bank_transfer',
    amount: overrides.amount ?? order.totalAmount,
    status: overrides.status ?? 'pending',
    rejectionReason: overrides.rejectionReason ?? null,
    verifiedBy: overrides.verifiedBy ?? null,
    verifiedAt: overrides.verifiedAt ?? null,
    proofPath: overrides.proofPath ?? null,
    providerReference: overrides.providerReference ?? null,
    providerQrData: overrides.providerQrData ?? null,
    providerExpiresAt: overrides.providerExpiresAt ?? null,
    createdAt: overrides.createdAt ?? now,
    updatedAt: overrides.updatedAt ?? now,
  };
}

export class MemoryTicketIssuer implements TicketIssuer {
  constructor(
    private readonly state: MemoryState,
    private readonly codeGenerator: () => string = generateTicketCode,
    private readonly failAfter: number | null = null,
  ) {}

  async issueWithinTransaction(orderId: bigint, _transaction: unknown): Promise<void> {
    const order = this.state.orders.find((item) => item.id === orderId);
    if (order === undefined) throw new Error('order not found');
    let issued = 0;
    for (const item of order.items) {
      for (let seq = 1; seq <= item.quantity; seq += 1) {
        const ticket: MemoryTicket = {
          id: BigInt(this.state.tickets.length + 1),
          orderItemId: item.id,
          userId: order.userId,
          seq,
          code: this.codeGenerator(),
          status: 'valid',
          createdAt: new Date(),
          updatedAt: new Date(),
          categoryName: item.categoryName,
          event: item.event,
          orderCode: order.orderCode,
        };
        this.state.tickets.push(ticket);
        issued += 1;
        if (this.failAfter !== null && issued >= this.failAfter) throw new Error('forced ticket failure');
      }
    }
  }
}

export class MemoryPaymentRepository implements PaymentRepository {
  proofUpdateError: Error | null = null;

  constructor(
    private readonly state: MemoryState,
    private readonly issuer: TicketIssuer = new MemoryTicketIssuer(state),
  ) {}

  async getOrderForCustomer(userId: bigint, orderId: bigint): Promise<PaymentOrder | null> {
    const order = this.state.orders.find((item) => item.id === orderId && item.userId === userId);
    if (order === undefined) return null;
    return { id: order.id, userId: order.userId, totalAmount: order.totalAmount, status: order.status, expiresAt: order.expiresAt };
  }

  async getPaymentByOrderId(orderId: bigint): Promise<Payment | null> {
    return this.state.payments.find((payment) => payment.orderId === orderId) ?? null;
  }

  async createPayment(orderId: bigint, method: PaymentMethod, amount: string, provider: QRISPaymentData): Promise<Payment | 'duplicate'> {
    if (this.state.payments.some((payment) => payment.orderId === orderId)) return 'duplicate';
    const order = this.state.orders.find((item) => item.id === orderId);
    if (order === undefined) throw new Error('order not found');
    const payment = memoryPayment(order, {
      id: BigInt(this.state.payments.length + 1),
      method,
      amount,
      providerReference: provider.providerReference,
      providerQrData: provider.providerQrData,
      providerExpiresAt: provider.providerExpiresAt,
    });
    this.state.payments.push(payment);
    return payment;
  }

  async reinitiatePayment(paymentId: bigint, method: PaymentMethod, amount: string, provider: QRISPaymentData): Promise<Payment | 'conflict'> {
    const payment = this.state.payments.find((item) => item.id === paymentId);
    if (payment === undefined || payment.status !== 'rejected') return 'conflict';
    payment.method = method;
    payment.amount = amount;
    payment.status = 'pending';
    payment.rejectionReason = null;
    payment.verifiedBy = null;
    payment.verifiedAt = null;
    payment.providerReference = provider.providerReference;
    payment.providerQrData = provider.providerQrData;
    payment.providerExpiresAt = provider.providerExpiresAt;
    payment.updatedAt = new Date();
    return payment;
  }

  async updateProof(paymentId: bigint, proofPath: string): Promise<ProofUpdateResult> {
    if (this.proofUpdateError !== null) throw this.proofUpdateError;
    const payment = this.state.payments.find((item) => item.id === paymentId);
    if (payment === undefined) return 'not_found';
    if (payment.status === 'verified') return 'verified';
    const previousProofPath = payment.proofPath;
    payment.proofPath = proofPath;
    payment.status = 'pending_verification';
    payment.rejectionReason = null;
    payment.verifiedBy = null;
    payment.verifiedAt = null;
    payment.updatedAt = new Date();
    return { payment, previousProofPath };
  }

  async adminList(status: PaymentStatus, limit: number, offset: number): Promise<PaymentPage> {
    const filtered = this.state.payments.filter((payment) => payment.status === status).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    return { items: filtered.slice(offset, offset + limit).map((payment) => this.withOrder(payment)), total: filtered.length };
  }

  async getAdmin(paymentId: bigint): Promise<Payment | null> {
    const payment = this.state.payments.find((item) => item.id === paymentId);
    return payment === undefined ? null : this.withOrder(payment);
  }

  async verify(input: VerifyPaymentInput): Promise<Payment | VerifyFailure> {
    const paymentSnapshot = this.state.payments.map((payment) => ({ ...payment }));
    const orderSnapshot = this.state.orders.map((order) => ({ ...order, items: order.items.map((item) => ({ ...item })) }));
    const ticketSnapshot = this.state.tickets.map((ticket) => ({ ...ticket }));
    try {
      const payment = this.state.payments.find((item) => item.id === input.paymentId);
      if (payment === undefined) return 'not_found';
      if (payment.status !== 'pending_verification') return 'not_pending_verification';
      const order = this.state.orders.find((item) => item.id === payment.orderId);
      if (order === undefined) return 'order_not_found';
      if (order.status !== 'pending') return 'order_not_pending';
      const now = new Date();
      if (order.expiresAt !== null && order.expiresAt.getTime() <= now.getTime()) return 'order_expired';
      if (input.action === 'approve') {
        const paymentCents = decimalCents(payment.amount);
        const orderCents = decimalCents(order.totalAmount);
        if (paymentCents === null || orderCents === null || paymentCents !== orderCents) return 'amount_mismatch';
      }
      payment.status = input.action === 'approve' ? 'verified' : 'rejected';
      payment.verifiedBy = input.adminId;
      payment.verifiedAt = now;
      payment.rejectionReason = input.action === 'reject' ? input.rejectionReason : null;
      payment.updatedAt = now;
      if (input.action === 'approve') {
        order.status = 'paid';
        await this.issuer.issueWithinTransaction(order.id, this.state);
      }
      return this.withOrder(payment);
    } catch (error) {
      this.state.payments = paymentSnapshot;
      this.state.orders = orderSnapshot;
      this.state.tickets = ticketSnapshot;
      throw error;
    }
  }

  private withOrder(payment: Payment): Payment {
    const order = this.state.orders.find((item) => item.id === payment.orderId);
    if (order === undefined) return { ...payment };
    return {
      ...payment,
      order: { orderCode: order.orderCode, status: order.status, customer: order.customer },
    };
  }
}

export class MemoryTicketRepository implements TicketRepository {
  constructor(private readonly state: MemoryState) {}

  async list(userId: bigint, limit: number, offset: number): Promise<TicketPage> {
    const tickets = this.state.tickets.filter((ticket) => ticket.userId === userId).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || (b.id > a.id ? 1 : b.id < a.id ? -1 : 0));
    return { items: tickets.slice(offset, offset + limit), total: tickets.length };
  }

  async get(userId: bigint, ticketId: bigint): Promise<Ticket | null> {
    return this.state.tickets.find((ticket) => ticket.userId === userId && ticket.id === ticketId) ?? null;
  }
}
