import type { MysqlClient, RowDataPacket } from '../config/mysql.js';
import type { EventRecord } from '../types/master.types.js';
import { hydrateEvents, type EventRow } from './master.repository.js';

export interface FavoriteRepository {
  listByUser(userId: bigint): Promise<EventRecord[]>;
  add(userId: bigint, eventId: bigint): Promise<'added' | 'event_missing'>;
  remove(userId: bigint, eventId: bigint): Promise<void>;
}

interface ExistsRow extends RowDataPacket {
  id: number | bigint;
}

export class MysqlFavoriteRepository implements FavoriteRepository {
  constructor(private readonly db: MysqlClient) {}

  async listByUser(userId: bigint): Promise<EventRecord[]> {
    const [rows] = await this.db.query<EventRow[]>(
      `SELECT e.id, e.title, e.description, e.location, e.event_date, e.start_time, e.image, e.status, e.sales_status, e.created_at, e.updated_at
       FROM user_favorites uf
       JOIN events e ON e.id = uf.event_id
       WHERE uf.user_id = ? AND e.status IN ('published', 'completed')
       ORDER BY uf.created_at DESC, uf.id DESC`,
      [userId.toString()],
    );
    return hydrateEvents(this.db, rows);
  }

  async add(userId: bigint, eventId: bigint): Promise<'added' | 'event_missing'> {
    const [existing] = await this.db.query<ExistsRow[]>(
      `SELECT id FROM events WHERE id = ? AND status IN ('published', 'completed') LIMIT 1`,
      [eventId.toString()],
    );
    if (existing.length === 0) return 'event_missing';

    await this.db.execute(
      `INSERT IGNORE INTO user_favorites (user_id, event_id) VALUES (?, ?)`,
      [userId.toString(), eventId.toString()],
    );
    return 'added';
  }

  async remove(userId: bigint, eventId: bigint): Promise<void> {
    await this.db.execute(
      `DELETE FROM user_favorites WHERE user_id = ? AND event_id = ?`,
      [userId.toString(), eventId.toString()],
    );
  }
}
