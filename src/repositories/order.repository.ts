import { randomBytes } from 'node:crypto';
import { withTransaction, type MysqlClient, type MysqlExecutor, type ResultSetHeader, type RowDataPacket } from '../config/mysql.js';
import type { CreateItem, Order, OrderPayment, OrderRepository, OrderStatus } from '../types/order.types.js';
import type { PaymentMethod, PaymentStatus } from '../types/payment.types.js';

interface OrderRow extends RowDataPacket {
  id: number | bigint;
  order_code: string;
  user_id: number | bigint;
  total_amount: string;
  status: string;
  expires_at: Date | null;
  created_at: Date;
  customer_id: number | bigint | null;
  customer_name: string | null;
  customer_email: string | null;
  customer_deleted_at: Date | null;
  payment_method: string | null;
  payment_amount: string | null;
  payment_status: string | null;
  payment_verified_by: number | bigint | null;
  payment_verified_at: Date | null;
  payment_rejection_reason: string | null;
}

interface OrderItemRow extends RowDataPacket {
  id: number | bigint;
  order_id: number | bigint;
  ticket_category_id: number | bigint;
  quantity: number;
  unit_price: string;
  subtotal: string;
  seat_labels: string | null;
  category_name: string | null;
  event_id: number | bigint | null;
  event_title: string | null;
}

async function hydrateOrders(db: MysqlExecutor, rows: OrderRow[], includePayment: boolean): Promise<Order[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((row) => String(row.id));
  const placeholders = ids.map(() => '?').join(', ');
  const [itemRows] = await db.query<OrderItemRow[]>(
    `SELECT oi.id, oi.order_id, oi.ticket_category_id, oi.quantity, oi.unit_price, oi.subtotal, oi.seat_labels,
            tc.name AS category_name, e.id AS event_id, e.title AS event_title
     FROM order_items oi
     LEFT JOIN ticket_categories tc ON tc.id = oi.ticket_category_id
     LEFT JOIN events e ON e.id = tc.event_id
     WHERE oi.order_id IN (${placeholders})
     ORDER BY oi.id ASC`,
    ids,
  );

  const itemsByOrder = new Map<string, OrderItemRow[]>();
  for (const item of itemRows) {
    const key = String(item.order_id);
    const list = itemsByOrder.get(key) ?? [];
    list.push(item);
    itemsByOrder.set(key, list);
  }

  return rows.map((row) => {
    const orderItems = itemsByOrder.get(String(row.id)) ?? [];
    const order: Order = {
      id: BigInt(row.id),
      orderCode: row.order_code,
      userId: BigInt(row.user_id),
      totalAmount: String(row.total_amount),
      status: row.status as OrderStatus,
      expiresAt: row.expires_at,
      createdAt: row.created_at,
      items: orderItems.map((item) => {
        const seatLabels = item.seat_labels
          ? item.seat_labels.split(',').map((s) => s.trim()).filter(Boolean)
          : undefined;
        return {
          id: BigInt(item.id),
          ticketCategoryId: BigInt(item.ticket_category_id),
          quantity: Number(item.quantity),
          unitPrice: String(item.unit_price),
          subtotal: String(item.subtotal),
          ...(seatLabels && seatLabels.length > 0 ? { seatLabels } : {}),
          ...(item.category_name === null ? {} : { categoryName: item.category_name }),
          ...(item.event_id === null ? {} : { eventId: BigInt(item.event_id) }),
          ...(item.event_title === null ? {} : { eventTitle: item.event_title }),
        };
      }),
      customer:
        row.customer_id === null || row.customer_deleted_at !== null
          ? { id: 0n, name: '', email: '' }
          : { id: BigInt(row.customer_id), name: row.customer_name ?? '', email: row.customer_email ?? '' },
    };

    const firstEvent = orderItems[0];
    if (firstEvent !== undefined && firstEvent.event_id !== null && firstEvent.event_title !== null) {
      order.event = { id: BigInt(firstEvent.event_id), title: firstEvent.event_title };
    }

    if (includePayment && row.payment_status !== null && row.payment_method !== null && row.payment_amount !== null) {
      const payment: OrderPayment = {
        method: row.payment_method as PaymentMethod,
        amount: String(row.payment_amount),
        status: row.payment_status as PaymentStatus,
        verifiedBy: row.payment_verified_by === null ? null : BigInt(row.payment_verified_by),
        verifiedAt: row.payment_verified_at ?? null,
        rejectionReason: row.payment_rejection_reason ?? null,
      };
      order.payment = payment;
    }

    return order;
  });
}

const baseOrderSelect = `
  SELECT o.id, o.order_code, o.user_id, o.total_amount, o.status, o.expires_at, o.created_at,
         u.id AS customer_id, u.name AS customer_name, u.email AS customer_email, u.deleted_at AS customer_deleted_at
  FROM orders o
  LEFT JOIN users u ON u.id = o.user_id
`;

const adminOrderSelect = `
  SELECT o.id, o.order_code, o.user_id, o.total_amount, o.status, o.expires_at, o.created_at,
         u.id AS customer_id, u.name AS customer_name, u.email AS customer_email, u.deleted_at AS customer_deleted_at,
         p.method AS payment_method, p.amount AS payment_amount, p.status AS payment_status,
         p.verified_by AS payment_verified_by, p.verified_at AS payment_verified_at, p.rejection_reason AS payment_rejection_reason
  FROM orders o
  LEFT JOIN users u ON u.id = o.user_id
  LEFT JOIN payments p ON p.order_id = o.id
`;

export class MysqlOrderRepository implements OrderRepository {
  constructor(private readonly db: MysqlClient) {}

  async create(userId: bigint, eventId: bigint, items: CreateItem[], ttlMs: number): Promise<Order | 'invalid_event' | 'invalid_category' | 'insufficient_quota' | 'seat_unavailable'> {
    return withTransaction(this.db, async (tx) => {
      const [events] = await tx.query<Array<RowDataPacket & { id: number | bigint; status: string; sales_status: string }>>(
        'SELECT id, status, sales_status FROM events WHERE id = ? LIMIT 1',
        [eventId.toString()],
      );
      const event = events[0];
      if (event === undefined || event.status !== 'published' || event.sales_status !== 'open') {
        return 'invalid_event' as const;
      }

      const ids = items.map((item) => item.categoryId.toString());
      const placeholders = ids.map(() => '?').join(', ');
      const [categories] = await tx.query<Array<RowDataPacket & { id: number | bigint; price: string; quota: number }>>(
        `SELECT id, price, quota FROM ticket_categories WHERE event_id = ? AND id IN (${placeholders}) ORDER BY id FOR UPDATE`,
        [eventId.toString(), ...ids],
      );
      if (categories.length !== items.length) return 'invalid_category' as const;

      const now = new Date();
      const [rows] = await tx.query<Array<RowDataPacket & { ticket_category_id: number | bigint; quantity: number; seat_labels: string | null; status: string; expires_at: Date | null }>>(
        `SELECT oi.ticket_category_id, oi.quantity, oi.seat_labels, o.status, o.expires_at
         FROM order_items oi
         JOIN orders o ON o.id = oi.order_id
         WHERE oi.ticket_category_id IN (${placeholders})
         FOR UPDATE`,
        ids,
      );

      const byId = new Map(categories.map((category) => [String(category.id), category]));
      const usage = new Map<string, [number, number]>();
      const occupiedSeatsByCat = new Map<string, Set<string>>();
      for (const row of rows) {
        const key = String(row.ticket_category_id);
        const current = usage.get(key) ?? [0, 0];
        const isActivePaid = row.status === 'paid';
        const isActivePending = row.status === 'pending' && row.expires_at && new Date(row.expires_at) > now;
        if (isActivePaid) current[0] += Number(row.quantity);
        if (isActivePending) current[1] += Number(row.quantity);
        usage.set(key, current);
        if ((isActivePaid || isActivePending) && row.seat_labels) {
          const seatSet = occupiedSeatsByCat.get(key) ?? new Set<string>();
          for (const seat of row.seat_labels.split(',').map((s) => s.trim()).filter(Boolean)) {
            seatSet.add(seat);
          }
          occupiedSeatsByCat.set(key, seatSet);
        }
      }

      for (const item of items) {
        if (!item.seatLabels || item.seatLabels.length === 0) continue;
        const occupied = occupiedSeatsByCat.get(String(item.categoryId));
        if (occupied && item.seatLabels.some((s) => occupied.has(s))) {
          return 'seat_unavailable' as const;
        }
      }

      let total = 0n;
      const prepared = items.map((item) => {
        const category = byId.get(String(item.categoryId));
        if (category === undefined) return null;
        const [whole, fraction = ''] = String(category.price).split('.');
        const unit = BigInt(whole ?? '0') * 100n + BigInt((fraction + '00').slice(0, 2));
        const subtotal = unit * BigInt(item.quantity);
        const [sold, reserved] = usage.get(String(item.categoryId)) ?? [0, 0];
        if (sold + reserved + item.quantity > Number(category.quota)) return null;
        total += subtotal;
        return {
          ...item,
          unitPrice: `${unit / 100n}.${(unit % 100n).toString().padStart(2, '0')}`,
          subtotal: `${subtotal / 100n}.${(subtotal % 100n).toString().padStart(2, '0')}`,
        };
      });
      if (prepared.some((item) => item === null)) return 'insufficient_quota' as const;

      const orderCode = `ORD-${randomBytes(8).toString('hex')}`;
      const totalAmount = `${total / 100n}.${(total % 100n).toString().padStart(2, '0')}`;
      const expiresAt = new Date(now.getTime() + ttlMs);

      const [orderResult] = await tx.execute<ResultSetHeader>(
        'INSERT INTO orders (order_code, user_id, total_amount, status, expires_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [orderCode, userId.toString(), totalAmount, 'pending', expiresAt, now, now],
      );
      const orderId = BigInt(orderResult.insertId);

      for (const item of prepared as CreateItem[]) {
        const seatCsv = item.seatLabels && item.seatLabels.length > 0 ? item.seatLabels.join(',') : null;
        await tx.execute(
          'INSERT INTO order_items (order_id, ticket_category_id, quantity, unit_price, subtotal, seat_labels, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
          [orderId.toString(), item.categoryId.toString(), item.quantity, item.unitPrice, item.subtotal, seatCsv, now, now],
        );
      }

      const [loadedRows] = await tx.query<OrderRow[]>(`${baseOrderSelect} WHERE o.id = ? LIMIT 1`, [orderId.toString()]);
      const hydrated = await hydrateOrders(tx, loadedRows, false);
      if (hydrated[0] === undefined) throw new Error('created order not found');
      return hydrated[0];
    });
  }

  async list(userId: bigint, limit: number, offset: number) {
    const [[rows], [totals]] = await Promise.all([
      this.db.query<OrderRow[]>(
        `${baseOrderSelect} WHERE o.user_id = ? ORDER BY o.created_at DESC LIMIT ? OFFSET ?`,
        [userId.toString(), limit, offset],
      ),
      this.db.query<Array<RowDataPacket & { total: number | bigint }>>(
        'SELECT COUNT(*) AS total FROM orders WHERE user_id = ?',
        [userId.toString()],
      ),
    ]);
    return { items: await hydrateOrders(this.db, rows, false), total: Number(totals[0]?.total ?? 0) };
  }

  async get(userId: bigint, id: bigint) {
    const [rows] = await this.db.query<OrderRow[]>(
      `${baseOrderSelect} WHERE o.id = ? AND o.user_id = ? LIMIT 1`,
      [id.toString(), userId.toString()],
    );
    const hydrated = await hydrateOrders(this.db, rows, false);
    return hydrated[0] ?? null;
  }

  async adminList(status: string, eventId: bigint | null, q: string, limit: number, offset: number) {
    const conditions = ['u.deleted_at IS NULL'];
    const params: unknown[] = [];

    if (status) {
      conditions.push('o.status = ?');
      params.push(status);
    }
    if (eventId !== null) {
      conditions.push('EXISTS (SELECT 1 FROM order_items oi JOIN ticket_categories tc ON tc.id = oi.ticket_category_id WHERE oi.order_id = o.id AND tc.event_id = ?)');
      params.push(eventId.toString());
    }
    if (q) {
      conditions.push('(o.order_code LIKE ? OR u.email LIKE ?)');
      params.push(`%${q}%`, `%${q}%`);
    }

    const whereSql = `WHERE ${conditions.join(' AND ')}`;
    const [[rows], [totals]] = await Promise.all([
      this.db.query<OrderRow[]>(
        `${adminOrderSelect} ${whereSql} ORDER BY o.created_at DESC, o.id DESC LIMIT ? OFFSET ?`,
        [...params, limit, offset],
      ),
      this.db.query<Array<RowDataPacket & { total: number | bigint }>>(
        `SELECT COUNT(*) AS total FROM orders o JOIN users u ON u.id = o.user_id ${whereSql}`,
        params,
      ),
    ]);
    return { items: await hydrateOrders(this.db, rows, true), total: Number(totals[0]?.total ?? 0) };
  }

  async adminGet(id: bigint) {
    const [rows] = await this.db.query<OrderRow[]>(
      `${adminOrderSelect} WHERE o.id = ? LIMIT 1`,
      [id.toString()],
    );
    const hydrated = await hydrateOrders(this.db, rows, true);
    return hydrated[0] ?? null;
  }
}
