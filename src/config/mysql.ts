import mysql, { type Pool, type PoolConnection, type ResultSetHeader, type RowDataPacket } from 'mysql2/promise';
import { logger } from '../utils/logger.js';

export type MysqlClient = Pool;
export type MysqlExecutor = Pool | PoolConnection;
export type { PoolConnection, ResultSetHeader, RowDataPacket };

let pool: Pool | undefined;
let activeDatabaseUrl: string | undefined;

export function createMysqlPool(databaseUrl: string): Pool {
  return mysql.createPool({
    uri: databaseUrl,
    waitForConnections: true,
    connectionLimit: 10,
    decimalNumbers: false,
    allowPublicKeyRetrieval: true,
    timezone: 'Z',
  });
}

/**
 * Lazily creates a single MySQL connection pool from DATABASE_URL.
 */
export function getMysqlPool(databaseUrl = process.env.DATABASE_URL): Pool {
  if (pool === undefined) {
    if (databaseUrl === undefined || databaseUrl.trim() === '') {
      throw new Error('DATABASE_URL is required to initialize MySQL pool');
    }
    activeDatabaseUrl = databaseUrl;
    pool = createMysqlPool(databaseUrl);
  } else if (databaseUrl !== undefined && activeDatabaseUrl !== undefined && databaseUrl !== activeDatabaseUrl) {
    throw new Error('MySQL pool already initialized with a different DATABASE_URL');
  }
  return pool;
}

/**
 * Returns true when `SELECT 1` succeeds. Driver errors are logged and converted to `false`.
 */
export async function checkDatabaseConnection(): Promise<boolean> {
  try {
    await getMysqlPool().query('SELECT 1');
    return true;
  } catch (error) {
    logger.warn('database_health_failed', { error });
    return false;
  }
}

export async function disconnectMysql(): Promise<void> {
  if (pool === undefined) {
    return;
  }
  const activePool = pool;
  pool = undefined;
  activeDatabaseUrl = undefined;
  await activePool.end();
}

export async function withTransaction<T>(
  db: Pool,
  fn: (tx: PoolConnection) => Promise<T>,
  isolationLevel?: 'REPEATABLE READ',
): Promise<T> {
  const conn = await db.getConnection();
  try {
    if (isolationLevel !== undefined) {
      await conn.query(`SET TRANSACTION ISOLATION LEVEL ${isolationLevel}`);
    }
    await conn.beginTransaction();
    const result = await fn(conn);
    await conn.commit();
    return result;
  } catch (error) {
    try {
      await conn.rollback();
    } catch {
      // Ignore rollback errors so original failure propagates.
    }
    throw error;
  } finally {
    conn.release();
  }
}

export function isDuplicateEntryError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const candidate = error as { code?: unknown; errno?: unknown };
  return candidate.code === 'ER_DUP_ENTRY' || candidate.errno === 1062;
}
