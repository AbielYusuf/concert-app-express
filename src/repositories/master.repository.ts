import { isDuplicateEntryError, withTransaction, type MysqlClient, type MysqlExecutor, type ResultSetHeader, type RowDataPacket } from '../config/mysql.js';
import type { Artist, ArtistRepository, ArtistWriteInput, Category, CategoryAvailability, CategoryOccupiedSeats, CategoryRepository, EventRecord, EventRepository, EventStatus, EventSummary, SalesStatus } from '../types/master.types.js';

interface ArtistRow extends RowDataPacket {
  id: number | bigint;
  name: string;
  description: string | null;
  photo: string | null;
  genre: string | null;
  origin: string | null;
  instagram_url: string | null;
  spotify_url: string | null;
  created_at: Date;
  updated_at: Date;
}

interface ArtistEventRow extends RowDataPacket {
  artist_id: number | bigint;
  id: number | bigint;
  title: string;
  event_date: Date;
  location: string;
  status: EventStatus;
}

export interface EventRow extends RowDataPacket {
  id: number | bigint;
  title: string;
  description: string;
  location: string;
  event_date: Date;
  start_time: string | Date | null;
  image: string | null;
  status: EventStatus;
  sales_status: SalesStatus;
  created_at: Date;
  updated_at: Date;
}

interface EventArtistRow extends ArtistRow {
  event_id: number | bigint;
}

interface CategoryRow extends RowDataPacket {
  id: number | bigint;
  event_id: number | bigint;
  name: string;
  price: string;
  quota: number;
  created_at: Date;
  updated_at: Date;
}

function parseStartTime(value: string | Date | null): Date | null {
  if (value === null) return null;
  if (value instanceof Date) return value;
  return new Date(`1970-01-01T${value}Z`);
}

function mapArtistRow(row: ArtistRow, events: EventSummary[] = []): Artist {
  return {
    id: BigInt(row.id),
    name: row.name,
    description: row.description,
    photo: row.photo,
    genre: row.genre ?? null,
    origin: row.origin ?? null,
    instagramUrl: row.instagram_url ?? null,
    spotifyUrl: row.spotify_url ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    events,
  };
}

function mapCategoryRow(row: CategoryRow): Category {
  return {
    id: BigInt(row.id),
    eventId: BigInt(row.event_id),
    name: row.name,
    price: String(row.price),
    quota: Number(row.quota),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapEventRow(row: EventRow, artists: Artist[] = [], ticketCategories: Category[] = []): EventRecord {
  return {
    id: BigInt(row.id),
    title: row.title,
    description: row.description,
    location: row.location,
    eventDate: row.event_date,
    startTime: parseStartTime(row.start_time),
    image: row.image,
    status: row.status,
    salesStatus: row.sales_status,
    artists,
    ticketCategories,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function hydrateArtists(db: MysqlExecutor, rows: ArtistRow[]): Promise<Artist[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((row) => String(row.id));
  const placeholders = ids.map(() => '?').join(', ');
  const [eventRows] = await db.query<ArtistEventRow[]>(
    `SELECT ea.artist_id, e.id, e.title, e.event_date, e.location, e.status
     FROM event_artists ea
     JOIN events e ON e.id = ea.event_id
     WHERE ea.artist_id IN (${placeholders})`,
    ids,
  );
  const byArtist = new Map<string, EventSummary[]>();
  for (const row of eventRows) {
    const key = String(row.artist_id);
    const list = byArtist.get(key) ?? [];
    list.push({
      id: BigInt(row.id),
      title: row.title,
      eventDate: row.event_date,
      location: row.location,
      status: row.status,
    });
    byArtist.set(key, list);
  }
  return rows.map((row) => mapArtistRow(row, byArtist.get(String(row.id)) ?? []));
}

export async function hydrateEvents(db: MysqlExecutor, rows: EventRow[]): Promise<EventRecord[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((row) => String(row.id));
  const placeholders = ids.map(() => '?').join(', ');
  const [[artistRows], [categoryRows]] = await Promise.all([
    db.query<EventArtistRow[]>(
      `SELECT ea.event_id, a.id, a.name, a.description, a.photo, a.genre, a.origin, a.instagram_url, a.spotify_url, a.created_at, a.updated_at
       FROM event_artists ea
       JOIN artists a ON a.id = ea.artist_id
       WHERE ea.event_id IN (${placeholders})`,
      ids,
    ),
    db.query<CategoryRow[]>(
      `SELECT id, event_id, name, price, quota, created_at, updated_at
       FROM ticket_categories
       WHERE event_id IN (${placeholders})`,
      ids,
    ),
  ]);
  const artistsByEvent = new Map<string, Artist[]>();
  for (const row of artistRows) {
    const key = String(row.event_id);
    const list = artistsByEvent.get(key) ?? [];
    list.push(mapArtistRow(row));
    artistsByEvent.set(key, list);
  }
  const categoriesByEvent = new Map<string, Category[]>();
  for (const row of categoryRows) {
    const key = String(row.event_id);
    const list = categoriesByEvent.get(key) ?? [];
    list.push(mapCategoryRow(row));
    categoriesByEvent.set(key, list);
  }
  return rows.map((row) =>
    mapEventRow(
      row,
      artistsByEvent.get(String(row.id)) ?? [],
      categoriesByEvent.get(String(row.id)) ?? [],
    ),
  );
}

export class MysqlArtistRepository implements ArtistRepository {
  constructor(private readonly db: MysqlClient) {}

  async list(q: string, limit: number, offset: number) {
    const whereSql = q ? 'WHERE name LIKE ? OR genre LIKE ? OR origin LIKE ?' : '';
    const params = q ? [`%${q}%`, `%${q}%`, `%${q}%`] : [];
    const [[rows], [totals]] = await Promise.all([
      this.db.query<ArtistRow[]>(
        `SELECT id, name, description, photo, genre, origin, instagram_url, spotify_url, created_at, updated_at FROM artists ${whereSql} ORDER BY name ASC, id ASC LIMIT ? OFFSET ?`,
        [...params, limit, offset],
      ),
      this.db.query<Array<RowDataPacket & { total: number | bigint }>>(
        `SELECT COUNT(*) AS total FROM artists ${whereSql}`,
        params,
      ),
    ]);
    return { items: await hydrateArtists(this.db, rows), total: Number(totals[0]?.total ?? 0) };
  }

  async get(id: bigint) {
    const [rows] = await this.db.query<ArtistRow[]>(
      'SELECT id, name, description, photo, genre, origin, instagram_url, spotify_url, created_at, updated_at FROM artists WHERE id = ? LIMIT 1',
      [id.toString()],
    );
    if (rows.length === 0) return null;
    const hydrated = await hydrateArtists(this.db, rows);
    return hydrated[0] ?? null;
  }

  async create(value: ArtistWriteInput) {
    const now = new Date();
    const [result] = await this.db.execute<ResultSetHeader>(
      'INSERT INTO artists (name, description, photo, genre, origin, instagram_url, spotify_url, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [
        value.name,
        value.description,
        value.photo,
        value.genre ?? null,
        value.origin ?? null,
        value.instagramUrl ?? null,
        value.spotifyUrl ?? null,
        now,
        now,
      ],
    );
    const created = await this.get(BigInt(result.insertId));
    if (created === null) throw new Error('created artist not found');
    return created;
  }

  async update(id: bigint, value: ArtistWriteInput) {
    const now = new Date();
    const [result] = await this.db.execute<ResultSetHeader>(
      'UPDATE artists SET name = ?, description = ?, photo = ?, genre = ?, origin = ?, instagram_url = ?, spotify_url = ?, updated_at = ? WHERE id = ?',
      [
        value.name,
        value.description,
        value.photo,
        value.genre ?? null,
        value.origin ?? null,
        value.instagramUrl ?? null,
        value.spotifyUrl ?? null,
        now,
        id.toString(),
      ],
    );
    return result.affectedRows === 1 ? this.get(id) : null;
  }

  async delete(id: bigint) {
    const [exists] = await this.db.query<Array<RowDataPacket & { n: number | bigint }>>(
      'SELECT COUNT(*) AS n FROM artists WHERE id = ?',
      [id.toString()],
    );
    if (Number(exists[0]?.n ?? 0) === 0) return 'missing' as const;
    const [associations] = await this.db.query<Array<RowDataPacket & { n: number | bigint }>>(
      'SELECT COUNT(*) AS n FROM event_artists WHERE artist_id = ?',
      [id.toString()],
    );
    if (Number(associations[0]?.n ?? 0) > 0) return 'conflict' as const;
    await this.db.execute('DELETE FROM artists WHERE id = ?', [id.toString()]);
    return 'ok' as const;
  }
}

export class MysqlEventRepository implements EventRepository {
  constructor(private readonly db: MysqlClient) {}

  async list(q: string, status: string, page: number, per: number) {
    const offset = (page - 1) * per;
    const conditions: string[] = [];
    const params: unknown[] = [];

    if (status !== '') {
      conditions.push('status = ?');
      params.push(status);
    } else {
      conditions.push("status = 'published' AND event_date >= CURDATE()");
    }
    if (q !== '') {
      conditions.push('title LIKE ?');
      params.push(`%${q}%`);
    }

    const whereSql = `WHERE ${conditions.join(' AND ')}`;
    const [[rows], [totals]] = await Promise.all([
      this.db.query<EventRow[]>(
        `SELECT id, title, description, location, event_date, start_time, image, status, sales_status, created_at, updated_at
         FROM events ${whereSql}
         ORDER BY event_date ASC, start_time ASC, id ASC
         LIMIT ? OFFSET ?`,
        [...params, per, offset],
      ),
      this.db.query<Array<RowDataPacket & { total: number | bigint }>>(
        `SELECT COUNT(*) AS total FROM events ${whereSql}`,
        params,
      ),
    ]);
    return { items: await hydrateEvents(this.db, rows), total: Number(totals[0]?.total ?? 0) };
  }

  async adminList(q: string, status: string, page: number, per: number) {
    const offset = (page - 1) * per;
    const conditions: string[] = [];
    const params: unknown[] = [];

    if (status !== '') {
      conditions.push('status = ?');
      params.push(status);
    }
    if (q !== '') {
      conditions.push('title LIKE ?');
      params.push(`%${q}%`);
    }

    const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const [[rows], [totals]] = await Promise.all([
      this.db.query<EventRow[]>(
        `SELECT id, title, description, location, event_date, start_time, image, status, sales_status, created_at, updated_at
         FROM events ${whereSql}
         ORDER BY created_at DESC, id DESC
         LIMIT ? OFFSET ?`,
        [...params, per, offset],
      ),
      this.db.query<Array<RowDataPacket & { total: number | bigint }>>(
        `SELECT COUNT(*) AS total FROM events ${whereSql}`,
        params,
      ),
    ]);
    return { items: await hydrateEvents(this.db, rows), total: Number(totals[0]?.total ?? 0) };
  }

  async get(id: bigint) {
    const [rows] = await this.db.query<EventRow[]>(
      'SELECT id, title, description, location, event_date, start_time, image, status, sales_status, created_at, updated_at FROM events WHERE id = ? LIMIT 1',
      [id.toString()],
    );
    if (rows.length === 0) return null;
    const hydrated = await hydrateEvents(this.db, rows);
    return hydrated[0] ?? null;
  }

  async create(value: Omit<EventRecord, 'id' | 'artists' | 'ticketCategories' | 'createdAt' | 'updatedAt'>) {
    const now = new Date();
    const startTimeStr = value.startTime === null ? null : value.startTime.toISOString().slice(11, 19);
    const [result] = await this.db.execute<ResultSetHeader>(
      `INSERT INTO events (title, description, location, event_date, start_time, image, status, sales_status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [value.title, value.description, value.location, value.eventDate, startTimeStr, value.image, value.status, value.salesStatus, now, now],
    );
    const created = await this.get(BigInt(result.insertId));
    if (created === null) throw new Error('created event not found');
    return created;
  }

  async update(id: bigint, value: Omit<EventRecord, 'id' | 'artists' | 'ticketCategories' | 'createdAt' | 'updatedAt'>) {
    const now = new Date();
    const startTimeStr = value.startTime === null ? null : value.startTime.toISOString().slice(11, 19);
    const [result] = await this.db.execute<ResultSetHeader>(
      `UPDATE events
       SET title = ?, description = ?, location = ?, event_date = ?, start_time = ?, image = ?, status = ?, sales_status = ?, updated_at = ?
       WHERE id = ?`,
      [value.title, value.description, value.location, value.eventDate, startTimeStr, value.image, value.status, value.salesStatus, now, id.toString()],
    );
    return result.affectedRows === 1 ? this.get(id) : null;
  }

  async delete(id: bigint) {
    const [exists] = await this.db.query<Array<RowDataPacket & { n: number | bigint }>>(
      'SELECT COUNT(*) AS n FROM events WHERE id = ?',
      [id.toString()],
    );
    if (Number(exists[0]?.n ?? 0) === 0) return 'missing' as const;
    const [cats] = await this.db.query<Array<RowDataPacket & { n: number | bigint }>>(
      'SELECT COUNT(*) AS n FROM ticket_categories WHERE event_id = ?',
      [id.toString()],
    );
    if (Number(cats[0]?.n ?? 0) > 0) return 'conflict' as const;
    await this.db.execute('DELETE FROM events WHERE id = ?', [id.toString()]);
    return 'ok' as const;
  }

  async salesStatus(id: bigint, status: SalesStatus) {
    const [result] = await this.db.execute<ResultSetHeader>(
      'UPDATE events SET sales_status = ?, updated_at = ? WHERE id = ?',
      [status, new Date(), id.toString()],
    );
    return result.affectedRows === 1 ? this.get(id) : null;
  }

  async replaceArtists(id: bigint, ids: bigint[]) {
    return withTransaction(this.db, async (tx) => {
      const [eventExists] = await tx.query<Array<RowDataPacket & { n: number | bigint }>>(
        'SELECT COUNT(*) AS n FROM events WHERE id = ?',
        [id.toString()],
      );
      if (Number(eventExists[0]?.n ?? 0) === 0) return 'missing' as const;

      if (ids.length > 0) {
        const placeholders = ids.map(() => '?').join(', ');
        const [artistCount] = await tx.query<Array<RowDataPacket & { n: number | bigint }>>(
          `SELECT COUNT(*) AS n FROM artists WHERE id IN (${placeholders})`,
          ids.map((item) => item.toString()),
        );
        if (Number(artistCount[0]?.n ?? 0) !== ids.length) return 'artist_missing' as const;
      }

      await tx.execute('DELETE FROM event_artists WHERE event_id = ?', [id.toString()]);
      if (ids.length > 0) {
        const valuePlaceholders = ids.map(() => '(?, ?)').join(', ');
        const flatParams = ids.flatMap((artistId) => [id.toString(), artistId.toString()]);
        await tx.execute(
          `INSERT INTO event_artists (event_id, artist_id) VALUES ${valuePlaceholders}`,
          flatParams,
        );
      }

      const [rows] = await tx.query<EventRow[]>(
        'SELECT id, title, description, location, event_date, start_time, image, status, sales_status, created_at, updated_at FROM events WHERE id = ? LIMIT 1',
        [id.toString()],
      );
      if (rows.length === 0) return 'missing' as const;
      const hydrated = await hydrateEvents(tx, rows);
      return hydrated[0] ?? 'missing';
    });
  }
}

export class MysqlCategoryRepository implements CategoryRepository {
  constructor(private readonly db: MysqlClient) {}

  async list(eventId: bigint, limit: number, offset: number) {
    const [exists] = await this.db.query<Array<RowDataPacket & { n: number | bigint }>>(
      'SELECT COUNT(*) AS n FROM events WHERE id = ?',
      [eventId.toString()],
    );
    if (Number(exists[0]?.n ?? 0) === 0) return null;
    const [[rows], [totals]] = await Promise.all([
      this.db.query<CategoryRow[]>(
        'SELECT id, event_id, name, price, quota, created_at, updated_at FROM ticket_categories WHERE event_id = ? ORDER BY name ASC, id ASC LIMIT ? OFFSET ?',
        [eventId.toString(), limit, offset],
      ),
      this.db.query<Array<RowDataPacket & { total: number | bigint }>>(
        'SELECT COUNT(*) AS total FROM ticket_categories WHERE event_id = ?',
        [eventId.toString()],
      ),
    ]);
    return { items: rows.map(mapCategoryRow), total: Number(totals[0]?.total ?? 0) };
  }

  async get(id: bigint) {
    const [rows] = await this.db.query<CategoryRow[]>(
      'SELECT id, event_id, name, price, quota, created_at, updated_at FROM ticket_categories WHERE id = ? LIMIT 1',
      [id.toString()],
    );
    return rows[0] === undefined ? null : mapCategoryRow(rows[0]);
  }

  async create(value: Pick<Category, 'eventId' | 'name' | 'price' | 'quota'>) {
    const [exists] = await this.db.query<Array<RowDataPacket & { n: number | bigint }>>(
      'SELECT COUNT(*) AS n FROM events WHERE id = ?',
      [value.eventId.toString()],
    );
    if (Number(exists[0]?.n ?? 0) === 0) return 'event_missing' as const;
    const now = new Date();
    try {
      const [result] = await this.db.execute<ResultSetHeader>(
        'INSERT INTO ticket_categories (event_id, name, price, quota, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
        [value.eventId.toString(), value.name, value.price, value.quota, now, now],
      );
      const created = await this.get(BigInt(result.insertId));
      if (created === null) throw new Error('created ticket category not found');
      return created;
    } catch (error) {
      if (isDuplicateEntryError(error)) return 'duplicate' as const;
      throw error;
    }
  }

  async update(id: bigint, value: Pick<Category, 'name' | 'price' | 'quota'>) {
    try {
      const [result] = await this.db.execute<ResultSetHeader>(
        'UPDATE ticket_categories SET name = ?, price = ?, quota = ?, updated_at = ? WHERE id = ?',
        [value.name, value.price, value.quota, new Date(), id.toString()],
      );
      if (result.affectedRows !== 1) return 'missing' as const;
      return (await this.get(id)) ?? 'missing';
    } catch (error) {
      if (isDuplicateEntryError(error)) return 'duplicate' as const;
      throw error;
    }
  }

  async delete(id: bigint) {
    const [exists] = await this.db.query<Array<RowDataPacket & { n: number | bigint }>>(
      'SELECT COUNT(*) AS n FROM ticket_categories WHERE id = ?',
      [id.toString()],
    );
    if (Number(exists[0]?.n ?? 0) === 0) return 'missing' as const;
    const [references] = await this.db.query<Array<RowDataPacket & { n: number | bigint }>>(
      'SELECT COUNT(*) AS n FROM order_items WHERE ticket_category_id = ?',
      [id.toString()],
    );
    if (Number(references[0]?.n ?? 0) > 0) return 'conflict' as const;
    await this.db.execute('DELETE FROM ticket_categories WHERE id = ?', [id.toString()]);
    return 'ok' as const;
  }

  async availability(eventId: bigint, now: Date): Promise<CategoryAvailability[] | 'event_missing'> {
    const [exists] = await this.db.query<Array<RowDataPacket & { n: number | bigint }>>(
      'SELECT COUNT(*) AS n FROM events WHERE id = ?',
      [eventId.toString()],
    );
    if (Number(exists[0]?.n ?? 0) === 0) return 'event_missing';
    const [categories] = await this.db.query<CategoryRow[]>(
      'SELECT id, event_id, name, price, quota, created_at, updated_at FROM ticket_categories WHERE event_id = ? ORDER BY name ASC, id ASC',
      [eventId.toString()],
    );
    if (categories.length === 0) return [];
    const ids = categories.map((item) => String(item.id));
    const placeholders = ids.map(() => '?').join(', ');
    const [usage] = await this.db.query<Array<RowDataPacket & { ticket_category_id: number | bigint; sold: number | bigint; reserved: number | bigint }>>(
      `SELECT oi.ticket_category_id,
              COALESCE(SUM(CASE WHEN o.status = 'paid' THEN oi.quantity ELSE 0 END), 0) AS sold,
              COALESCE(SUM(CASE WHEN o.status = 'pending' AND o.expires_at > ? THEN oi.quantity ELSE 0 END), 0) AS reserved
       FROM order_items oi
       JOIN orders o ON o.id = oi.order_id
       WHERE oi.ticket_category_id IN (${placeholders})
       GROUP BY oi.ticket_category_id`,
      [now, ...ids],
    );
    const byId = new Map(usage.map((row) => [String(row.ticket_category_id), row]));
    return categories.map((item) => {
      const row = byId.get(String(item.id));
      const sold = Number(row?.sold ?? 0);
      const reserved = Number(row?.reserved ?? 0);
      const quota = Number(item.quota);
      return { categoryId: BigInt(item.id), name: item.name, quota, sold, reserved, available: quota - sold - reserved };
    });
  }

  async occupiedSeats(eventId: bigint, now: Date): Promise<CategoryOccupiedSeats[] | 'event_missing'> {
    const [exists] = await this.db.query<Array<RowDataPacket & { n: number | bigint }>>(
      'SELECT COUNT(*) AS n FROM events WHERE id = ?',
      [eventId.toString()],
    );
    if (Number(exists[0]?.n ?? 0) === 0) return 'event_missing';
    const [categories] = await this.db.query<Array<RowDataPacket & { id: number | bigint }>>(
      'SELECT id FROM ticket_categories WHERE event_id = ? ORDER BY id ASC',
      [eventId.toString()],
    );
    if (categories.length === 0) return [];
    const ids = categories.map((item) => String(item.id));
    const placeholders = ids.map(() => '?').join(', ');
    const [rows] = await this.db.query<Array<RowDataPacket & { ticket_category_id: number | bigint; seat_labels: string | null }>>(
      `SELECT oi.ticket_category_id, oi.seat_labels
       FROM order_items oi
       JOIN orders o ON o.id = oi.order_id
       WHERE oi.ticket_category_id IN (${placeholders})
         AND oi.seat_labels IS NOT NULL
         AND (o.status = 'paid' OR (o.status = 'pending' AND o.expires_at > ?))`,
      [...ids, now],
    );
    const byCat = new Map<string, Set<string>>();
    for (const row of rows) {
      if (!row.seat_labels) continue;
      const key = String(row.ticket_category_id);
      const set = byCat.get(key) ?? new Set<string>();
      for (const seat of row.seat_labels.split(',').map((s) => s.trim()).filter(Boolean)) {
        set.add(seat);
      }
      byCat.set(key, set);
    }
    return categories.map((item) => ({
      categoryId: BigInt(item.id),
      occupiedSeats: [...(byCat.get(String(item.id)) ?? [])].sort(),
    }));
  }
}
