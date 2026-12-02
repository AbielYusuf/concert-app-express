import type { MysqlClient, PoolConnection, RowDataPacket } from '../config/mysql.js';
import { createTicketSeed, generateTicketCode, isTicketCodeCollision } from '../services/ticket.issuance.js';
import type { Ticket, TicketIssuer, TicketPage, TicketRepository, TicketStatus } from '../types/ticket.types.js';

interface TicketRow extends RowDataPacket {
  id: number | bigint;
  code: string;
  status: TicketStatus;
  created_at: Date;
  category_name: string;
  order_code: string;
  event_id: number | bigint;
  event_title: string;
  event_date: Date;
  event_location: string;
}

function mapTicket(row: TicketRow): Ticket {
  return {
    id: BigInt(row.id),
    code: row.code,
    status: row.status,
    createdAt: row.created_at,
    categoryName: row.category_name,
    orderCode: row.order_code,
    event: {
      id: BigInt(row.event_id),
      title: row.event_title,
      eventDate: row.event_date,
      location: row.event_location,
    },
  };
}

const ticketSelect = `
  SELECT t.id, t.code, t.status, t.created_at,
         tc.name AS category_name,
         o.order_code AS order_code,
         e.id AS event_id, e.title AS event_title, e.event_date AS event_date, e.location AS event_location
  FROM tickets t
  JOIN order_items oi ON oi.id = t.order_item_id
  JOIN orders o ON o.id = oi.order_id
  JOIN ticket_categories tc ON tc.id = oi.ticket_category_id
  JOIN events e ON e.id = tc.event_id
`;

export class MysqlTicketRepository implements TicketRepository, TicketIssuer {
  constructor(
    private readonly db: MysqlClient,
    private readonly codeGenerator: () => string = generateTicketCode,
  ) {}

  async issueWithinTransaction(orderId: bigint, transaction: unknown): Promise<void> {
    const tx = transaction as PoolConnection;
    const [items] = await tx.query<Array<RowDataPacket & { id: number | bigint; quantity: number }>>(
      'SELECT id, quantity FROM order_items WHERE order_id = ? ORDER BY id ASC',
      [orderId.toString()],
    );
    const now = new Date();
    for (const item of items) {
      for (let seq = 1; seq <= item.quantity; seq += 1) {
        for (let attempt = 0; attempt < 5; attempt += 1) {
          const seed = createTicketSeed({ id: BigInt(item.id), quantity: item.quantity }, seq, now, this.codeGenerator);
          try {
            await tx.execute(
              'INSERT INTO tickets (order_item_id, seq, code, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
              [seed.orderItemId.toString(), seed.seq, seed.code, seed.status, seed.createdAt, seed.updatedAt],
            );
            break;
          } catch (error) {
            if (!isTicketCodeCollision(error) || attempt === 4) throw error;
          }
        }
      }
    }
  }

  async list(userId: bigint, limit: number, offset: number): Promise<TicketPage> {
    const [items] = await this.db.query<TicketRow[]>(
      `${ticketSelect} WHERE o.user_id = ? ORDER BY t.created_at DESC, t.id DESC LIMIT ? OFFSET ?`,
      [userId.toString(), limit, offset],
    );
    const [totals] = await this.db.query<Array<RowDataPacket & { total: number | bigint }>>(
      'SELECT COUNT(*) AS total FROM tickets t JOIN order_items oi ON oi.id = t.order_item_id JOIN orders o ON o.id = oi.order_id WHERE o.user_id = ?',
      [userId.toString()],
    );
    return { items: items.map(mapTicket), total: Number(totals[0]?.total ?? 0) };
  }

  async get(userId: bigint, ticketId: bigint): Promise<Ticket | null> {
    const [rows] = await this.db.query<TicketRow[]>(
      `${ticketSelect} WHERE t.id = ? AND o.user_id = ? LIMIT 1`,
      [ticketId.toString(), userId.toString()],
    );
    return rows[0] === undefined ? null : mapTicket(rows[0]);
  }
}
