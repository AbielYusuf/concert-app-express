import { isDuplicateEntryError, type MysqlClient, type RowDataPacket } from '../config/mysql.js';
import { AppError } from '../utils/app-error.js';
import type { Role, StoredUser, UserRepository } from '../types/auth.types.js';

interface UserRow extends RowDataPacket {
  id: number | bigint;
  name: string;
  email: string;
  password_hash: string;
  role: Role;
  deleted_at: Date | null;
}

function mapUser(row: UserRow): StoredUser {
  return {
    id: BigInt(row.id),
    name: row.name,
    email: row.email,
    passwordHash: row.password_hash,
    role: row.role,
    deletedAt: row.deleted_at,
  };
}

export class MysqlUserRepository implements UserRepository {
  constructor(private readonly db: MysqlClient) {}

  async findByEmail(email: string): Promise<StoredUser | null> {
    const [rows] = await this.db.query<UserRow[]>(
      'SELECT id, name, email, password_hash, role, deleted_at FROM users WHERE email = ? LIMIT 1',
      [email],
    );
    return rows[0] === undefined ? null : mapUser(rows[0]);
  }

  async findById(id: bigint): Promise<StoredUser | null> {
    const [rows] = await this.db.query<UserRow[]>(
      'SELECT id, name, email, password_hash, role, deleted_at FROM users WHERE id = ? LIMIT 1',
      [id.toString()],
    );
    return rows[0] === undefined ? null : mapUser(rows[0]);
  }

  async countByEmail(email: string): Promise<number> {
    const [rows] = await this.db.query<Array<RowDataPacket & { n: number | bigint }>>(
      'SELECT COUNT(*) AS n FROM users WHERE email = ?',
      [email],
    );
    return Number(rows[0]?.n ?? 0);
  }

  async create(input: { name: string; email: string; passwordHash: string; role: Role }): Promise<StoredUser> {
    const now = new Date();
    try {
      const [result] = await this.db.execute(
        'INSERT INTO users (name, email, password_hash, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
        [input.name, input.email, input.passwordHash, input.role, now, now],
      );
      const insertId = BigInt((result as { insertId: number | bigint }).insertId);
      const created = await this.findById(insertId);
      if (created === null) throw new Error('created user not found');
      return created;
    } catch (error) {
      if (isDuplicateEntryError(error)) throw new AppError('email already registered', 409);
      throw error;
    }
  }

  async updateProfile(id: bigint, input: { name: string; email: string }): Promise<StoredUser | null> {
    const now = new Date();
    try {
      await this.db.execute(
        'UPDATE users SET name = ?, email = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL',
        [input.name, input.email, now, id.toString()],
      );
      return await this.findById(id);
    } catch (error) {
      if (isDuplicateEntryError(error)) throw new AppError('email already registered', 409);
      throw error;
    }
  }

  async updatePassword(id: bigint, passwordHash: string): Promise<boolean> {
    const now = new Date();
    const [result] = await this.db.execute(
      'UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL',
      [passwordHash, now, id.toString()],
    );
    return Number((result as { affectedRows?: number }).affectedRows ?? 0) === 1;
  }
}
