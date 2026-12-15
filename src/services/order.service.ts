import { AppError } from '../utils/app-error.js';
import type { CreateItem, Order, OrderRepository } from '../types/order.types.js';

const statuses = new Set(['pending', 'paid', 'cancelled', 'expired']);
const cents = (value: string) => {
  if (!/^\d+(\.\d{1,2})?$/.test(value)) throw new AppError('invalid order data', 400);
  const [whole, fraction = ''] = value.split('.');
  return BigInt(whole ?? '0') * 100n + BigInt((fraction + '00').slice(0, 2));
};
const money = (value: bigint) => `${value / 100n}.${(value % 100n).toString().padStart(2, '0')}`;
const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

export class OrderService {
  constructor(private readonly repo: OrderRepository, private readonly ttlMs: number) {}

  async create(userId: bigint, body: unknown): Promise<Order> {
    if (!record(body) || !Number.isSafeInteger(body.event_id) || (body.event_id as number) <= 0 ||
      !Array.isArray(body.items) || body.items.length === 0 || this.ttlMs <= 0) {
      throw new AppError('invalid order data', 400);
    }
    const seen = new Set<string>();
    const items: CreateItem[] = [];
    for (const raw of body.items) {
      if (!record(raw) || !Number.isSafeInteger(raw.ticket_category_id) || !Number.isSafeInteger(raw.quantity)) {
        throw new AppError('invalid order data', 400);
      }
      const categoryId = raw.ticket_category_id as number;
      const quantity = raw.quantity as number;
      if (categoryId <= 0 || quantity <= 0 || seen.has(String(categoryId))) throw new AppError('invalid order items', 400);
      seen.add(String(categoryId));

      let seatLabels: string[] | undefined;
      if (raw.seat_labels !== undefined) {
        if (!Array.isArray(raw.seat_labels) || raw.seat_labels.length !== quantity) {
          throw new AppError('invalid seat selection', 400);
        }
        const normalized: string[] = [];
        const seatSet = new Set<string>();
        for (const s of raw.seat_labels) {
          if (typeof s !== 'string') throw new AppError('invalid seat selection', 400);
          const clean = s.trim().toUpperCase();
          if (!/^(?:[A-Z0-9]{1,6}-)?[A-Z]{1,2}\d{1,3}$/.test(clean) || seatSet.has(clean)) {
            throw new AppError('invalid seat selection', 400);
          }
          seatSet.add(clean);
          normalized.push(clean);
        }
        seatLabels = normalized;
      }

      items.push({
        categoryId: BigInt(categoryId),
        quantity,
        unitPrice: '',
        subtotal: '',
        ...(seatLabels === undefined ? {} : { seatLabels }),
      });
    }
    const result = await this.repo.create(userId, BigInt(body.event_id as number), items, this.ttlMs);
    if (result === 'invalid_event') throw new AppError('event is not available for ordering', 400);
    if (result === 'invalid_category') throw new AppError('ticket category does not belong to event', 400);
    if (result === 'insufficient_quota') throw new AppError('insufficient ticket quota', 409);
    if (result === 'seat_unavailable') throw new AppError('selected seat is no longer available', 409);
    return result;
  }

  async list(userId: bigint, page: number, per: number) {
    if (page < 1 || per < 1) throw new AppError('invalid pagination', 400);
    const actual = Math.min(per, 100);
    const result = await this.repo.list(userId, actual, (page - 1) * actual);
    return { ...result, page, per: actual };
  }

  async get(userId: bigint, orderId: bigint) {
    const order = await this.repo.get(userId, orderId);
    if (order === null) throw new AppError('order not found', 404);
    return order;
  }

  async adminList(status: string, eventId: bigint | null, q: string, page: number, per: number) {
    if (page < 1 || per < 1) throw new AppError('invalid pagination', 400);
    if (status && !statuses.has(status)) throw new AppError('invalid order status', 400);
    const actual = Math.min(per, 100);
    const result = await this.repo.adminList(status, eventId, q.trim(), actual, (page - 1) * actual);
    return { ...result, page, per: actual };
  }

  async adminGet(orderId: bigint) {
    const order = await this.repo.adminGet(orderId);
    if (order === null) throw new AppError('order not found', 404);
    return order;
  }
}

export { cents, money };
