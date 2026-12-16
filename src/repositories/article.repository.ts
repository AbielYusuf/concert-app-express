import { isDuplicateEntryError, type MysqlClient, type ResultSetHeader, type RowDataPacket } from '../config/mysql.js';
import type { Article, ArticleRepository, ArticleStatus, ArticleWriteInput } from '../types/article.types.js';

interface ArticleRow extends RowDataPacket {
  id: number | bigint;
  title: string;
  slug: string;
  category: string;
  excerpt: string | null;
  content: string;
  cover_image: string | null;
  author_name: string;
  status: ArticleStatus;
  published_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

function mapArticleRow(row: ArticleRow): Article {
  return {
    id: BigInt(row.id),
    title: row.title,
    slug: row.slug,
    category: row.category,
    excerpt: row.excerpt,
    content: row.content,
    coverImage: row.cover_image,
    authorName: row.author_name,
    status: row.status,
    publishedAt: row.published_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

const SELECT_COLUMNS =
  'id, title, slug, category, excerpt, content, cover_image, author_name, status, published_at, created_at, updated_at';

export class MysqlArticleRepository implements ArticleRepository {
  constructor(private readonly db: MysqlClient) {}

  async listPublic(q: string, category: string, limit: number, offset: number) {
    const conditions: string[] = ["status = 'published'"];
    const params: unknown[] = [];

    if (category) {
      conditions.push('category = ?');
      params.push(category);
    }
    if (q) {
      conditions.push('(title LIKE ? OR excerpt LIKE ? OR content LIKE ? OR category LIKE ?)');
      params.push(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`);
    }

    const whereSql = `WHERE ${conditions.join(' AND ')}`;
    const [[rows], [totals]] = await Promise.all([
      this.db.query<ArticleRow[]>(
        `SELECT ${SELECT_COLUMNS} FROM articles ${whereSql} ORDER BY COALESCE(published_at, created_at) DESC, id DESC LIMIT ? OFFSET ?`,
        [...params, limit, offset],
      ),
      this.db.query<Array<RowDataPacket & { total: number | bigint }>>(
        `SELECT COUNT(*) AS total FROM articles ${whereSql}`,
        params,
      ),
    ]);
    return { items: rows.map(mapArticleRow), total: Number(totals[0]?.total ?? 0) };
  }

  async getBySlugPublic(slug: string) {
    const [rows] = await this.db.query<ArticleRow[]>(
      `SELECT ${SELECT_COLUMNS} FROM articles WHERE slug = ? AND status = 'published' LIMIT 1`,
      [slug],
    );
    return rows[0] === undefined ? null : mapArticleRow(rows[0]);
  }

  async listAdmin(q: string, status: string, category: string, limit: number, offset: number) {
    const conditions: string[] = [];
    const params: unknown[] = [];

    if (status) {
      conditions.push('status = ?');
      params.push(status);
    }
    if (category) {
      conditions.push('category = ?');
      params.push(category);
    }
    if (q) {
      conditions.push('(title LIKE ? OR slug LIKE ? OR excerpt LIKE ? OR category LIKE ? OR author_name LIKE ?)');
      params.push(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`);
    }

    const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const [[rows], [totals]] = await Promise.all([
      this.db.query<ArticleRow[]>(
        `SELECT ${SELECT_COLUMNS} FROM articles ${whereSql} ORDER BY updated_at DESC, id DESC LIMIT ? OFFSET ?`,
        [...params, limit, offset],
      ),
      this.db.query<Array<RowDataPacket & { total: number | bigint }>>(
        `SELECT COUNT(*) AS total FROM articles ${whereSql}`,
        params,
      ),
    ]);
    return { items: rows.map(mapArticleRow), total: Number(totals[0]?.total ?? 0) };
  }

  async getById(id: bigint) {
    const [rows] = await this.db.query<ArticleRow[]>(
      `SELECT ${SELECT_COLUMNS} FROM articles WHERE id = ? LIMIT 1`,
      [id.toString()],
    );
    return rows[0] === undefined ? null : mapArticleRow(rows[0]);
  }

  async create(value: ArticleWriteInput) {
    const now = new Date();
    try {
      const [result] = await this.db.execute<ResultSetHeader>(
        `INSERT INTO articles (title, slug, category, excerpt, content, cover_image, author_name, status, published_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          value.title,
          value.slug,
          value.category,
          value.excerpt,
          value.content,
          value.coverImage,
          value.authorName,
          value.status,
          value.publishedAt,
          now,
          now,
        ],
      );
      const created = await this.getById(BigInt(result.insertId));
      if (created === null) throw new Error('created article not found');
      return created;
    } catch (error) {
      if (isDuplicateEntryError(error)) return 'duplicate_slug' as const;
      throw error;
    }
  }

  async update(id: bigint, value: ArticleWriteInput) {
    const now = new Date();
    try {
      const [result] = await this.db.execute<ResultSetHeader>(
        `UPDATE articles
         SET title = ?, slug = ?, category = ?, excerpt = ?, content = ?, cover_image = ?, author_name = ?, status = ?, published_at = ?, updated_at = ?
         WHERE id = ?`,
        [
          value.title,
          value.slug,
          value.category,
          value.excerpt,
          value.content,
          value.coverImage,
          value.authorName,
          value.status,
          value.publishedAt,
          now,
          id.toString(),
        ],
      );
      if (result.affectedRows !== 1) return 'missing' as const;
      return (await this.getById(id)) ?? 'missing';
    } catch (error) {
      if (isDuplicateEntryError(error)) return 'duplicate_slug' as const;
      throw error;
    }
  }

  async delete(id: bigint) {
    const [result] = await this.db.execute<ResultSetHeader>(
      'DELETE FROM articles WHERE id = ?',
      [id.toString()],
    );
    return result.affectedRows === 1 ? ('ok' as const) : ('missing' as const);
  }
}
