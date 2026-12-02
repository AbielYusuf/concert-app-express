import type { MysqlClient, RowDataPacket } from '../config/mysql.js';
import type { DashboardEventSummary, DashboardRepository, DashboardSummary } from '../types/dashboard.types.js';

const orderEventMap = `(
  SELECT oi.order_id, MIN(tc.event_id) AS event_id
  FROM order_items oi
  JOIN ticket_categories tc ON tc.id = oi.ticket_category_id
  GROUP BY oi.order_id
) ev`;

function integer(value: unknown): number {
  return Number(value ?? 0);
}

function decimalString(value: unknown): string {
  return String(value ?? '0').replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
}

export class MysqlDashboardRepository implements DashboardRepository {
  constructor(private readonly db: MysqlClient) {}

  async summary(now: Date): Promise<DashboardSummary> {
    const [ticketsSold] = await this.db.query<Array<RowDataPacket & { value: number | bigint }>>(`
      SELECT COALESCE(SUM(oi.quantity), 0) AS value
      FROM order_items oi
      JOIN orders o ON o.id = oi.order_id
      WHERE o.status = 'paid'
    `);
    const [totalOrders] = await this.db.query<Array<RowDataPacket & { value: number | bigint }>>(
      'SELECT COUNT(*) AS value FROM orders',
    );
    const [payments] = await this.db.query<Array<RowDataPacket & { successful_payments: number | bigint; total_revenue: unknown }>>(`
      SELECT COUNT(*) AS successful_payments, COALESCE(SUM(amount), 0) AS total_revenue
      FROM payments
      WHERE status = 'verified'
    `);
    const [pendingOrders] = await this.db.query<Array<RowDataPacket & { value: number | bigint }>>(
      "SELECT COUNT(*) AS value FROM orders WHERE status = 'pending' AND expires_at > ?",
      [now],
    );
    const [pendingVerification] = await this.db.query<Array<RowDataPacket & { value: number | bigint }>>(
      "SELECT COUNT(*) AS value FROM payments WHERE status = 'pending_verification'",
    );

    const [soldRows] = await this.db.query<Array<RowDataPacket & { event_id: number | bigint; tickets_sold: number | bigint }>>(`
      SELECT ev.event_id, COALESCE(SUM(oi.quantity), 0) AS tickets_sold
      FROM orders o
      JOIN ${orderEventMap} ON ev.order_id = o.id
      JOIN order_items oi ON oi.order_id = o.id
      WHERE o.status = 'paid'
      GROUP BY ev.event_id
    `);
    const [countRows] = await this.db.query<Array<RowDataPacket & { event_id: number | bigint; total_orders: number | bigint }>>(`
      SELECT ev.event_id, COUNT(*) AS total_orders
      FROM orders o
      JOIN ${orderEventMap} ON ev.order_id = o.id
      GROUP BY ev.event_id
    `);
    const [revenueRows] = await this.db.query<Array<RowDataPacket & { event_id: number | bigint; revenue: unknown }>>(`
      SELECT ev.event_id, COALESCE(SUM(p.amount), 0) AS revenue
      FROM payments p
      JOIN orders o ON o.id = p.order_id
      JOIN ${orderEventMap} ON ev.order_id = o.id
      WHERE p.status = 'verified'
      GROUP BY ev.event_id
    `);

    const sold = new Map(soldRows.map((row) => [integer(row.event_id), integer(row.tickets_sold)]));
    const counts = new Map(countRows.map((row) => [integer(row.event_id), integer(row.total_orders)]));
    const revenue = new Map(revenueRows.map((row) => [integer(row.event_id), decimalString(row.revenue)]));
    const ids = [...new Set([...sold.keys(), ...counts.keys(), ...revenue.keys()])].sort((a, b) => a - b);
    const perEvent = new Map<number, DashboardEventSummary>(ids.map((id) => [id, {
      event_id: id,
      title: '',
      tickets_sold: sold.get(id) ?? 0,
      total_orders: counts.get(id) ?? 0,
      revenue: revenue.get(id) ?? '0',
    }]));

    if (ids.length > 0) {
      const placeholders = ids.map(() => '?').join(', ');
      const [events] = await this.db.query<Array<RowDataPacket & { id: number | bigint; title: string }>>(
        `SELECT id, title FROM events WHERE id IN (${placeholders})`,
        ids,
      );
      for (const event of events) {
        const summary = perEvent.get(integer(event.id));
        if (summary !== undefined) summary.title = event.title;
      }
    }

    return {
      tickets_sold: integer(ticketsSold[0]?.value),
      total_orders: integer(totalOrders[0]?.value),
      successful_payments: integer(payments[0]?.successful_payments),
      total_revenue: decimalString(payments[0]?.total_revenue),
      pending_orders: integer(pendingOrders[0]?.value),
      pending_verification_payments: integer(pendingVerification[0]?.value),
      per_event: ids.map((id) => perEvent.get(id)!),
    };
  }
}
