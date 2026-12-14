import { z } from 'zod';
import { isAbsolute } from 'node:path';
import { isValidDurationMs, isValidDurationSeconds } from '../utils/duration.js';

const NODE_ENVS = ['development', 'test', 'production'] as const;
export type NodeEnv = (typeof NODE_ENVS)[number];

const DEVELOPMENT_DATABASE = 'concert_express_dev';
const TEST_DATABASE = 'concert_express_test';

const SYSTEM_DATABASES = new Set([
  'concert_app',
  'mysql',
  'information_schema',
  'performance_schema',
  'sys',
]);

const JWT_PLACEHOLDER_FRAGMENTS = [
  'change-me',
  'change_me',
  'change-this',
  'changeme',
  'replace-me',
  'replace_me',
  'replace-with',
  'your-secret',
  'your_secret',
  'placeholder',
  'example-secret',
  'test-secret',
  'development-secret',
  'secret-key',
];

function parseFrontendOrigin(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new EnvironmentValidationError(['FRONTEND_ORIGIN must be a valid HTTP(S) origin']);
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username !== '' || url.password !== '' || url.pathname !== '/' || url.search !== '' || url.hash !== '') {
    throw new EnvironmentValidationError(['FRONTEND_ORIGIN must be an HTTP(S) origin without credentials, path, query, or hash']);
  }
  return url.origin;
}

function isPlaceholderSecret(value: string): boolean {
  const normalized = value.trim().toLowerCase();
  if (normalized.length === 0) {
    return true;
  }
  if (JWT_PLACEHOLDER_FRAGMENTS.some((fragment) => normalized.includes(fragment))) {
    return true;
  }
  return new Set(normalized).size < 8;
}

const rawEnvSchema = z.object({
  NODE_ENV: z.enum(NODE_ENVS).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(8080),
  DATABASE_URL: z.string().trim().min(1, 'DATABASE_URL is required'),
  FRONTEND_ORIGIN: z.string().trim().min(1).default('http://localhost:5173'),
  JWT_SECRET: z
    .string()
    .min(32, 'JWT_SECRET must be at least 32 characters')
    .refine((value) => !isPlaceholderSecret(value), {
      message: 'JWT_SECRET must not be a known placeholder or low-entropy value',
    }),
  JWT_EXPIRATION: z
    .string()
    .refine(isValidDurationSeconds, { message: 'JWT_EXPIRATION must be a valid Go-style duration of at least one second' })
    .default('24h'),
  ORDER_PENDING_TTL: z.string()
    .refine(isValidDurationMs, { message: 'ORDER_PENDING_TTL must be a valid positive Go-style duration' })
    .default('15m'),
  BANK_NAME: z.string().trim().default(''),
  BANK_ACCOUNT_HOLDER: z.string().trim().default(''),
  BANK_ACCOUNT_NUMBER: z.string().trim().default(''),
  MIDTRANS_SERVER_KEY: z.string().trim().default(''),
  MIDTRANS_CLIENT_KEY: z.string().trim().default(''),
  MIDTRANS_IS_PRODUCTION: z.enum(['true', 'false']).default('false'),
  FIREBASE_PROJECT_ID: z.string().trim().default(''),
  STORAGE_PATH: z.string().trim().min(1, 'STORAGE_PATH must not be empty').default('storage/payment-proofs'),
  PAYMENT_MAX_UPLOAD: z.coerce
    .number()
    .int()
    .positive('PAYMENT_MAX_UPLOAD must be a positive integer')
    .default(5_242_880),
  RATE_LIMIT_ENABLED: z.enum(['true', 'false']).optional(),
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(10).default(0),
  RATE_LIMIT_WINDOW_SECONDS: z.coerce.number().int().min(1).max(86_400).default(60),
  RATE_LIMIT_AUTH_MAX: z.coerce.number().int().min(1).max(100_000).default(10),
  RATE_LIMIT_UPLOAD_MAX: z.coerce.number().int().min(1).max(100_000).default(10),
  RATE_LIMIT_ORDER_MAX: z.coerce.number().int().min(1).max(100_000).default(30),
  RATE_LIMIT_PUBLIC_MAX: z.coerce.number().int().min(1).max(100_000).default(120),
  RATE_LIMIT_GENERAL_MAX: z.coerce.number().int().min(1).max(100_000).default(120),
});

export interface Env {
  readonly nodeEnv: NodeEnv;
  readonly port: number;
  readonly databaseUrl: string;
  readonly databaseName: string;
  readonly frontendOrigin: string;
  readonly jwtSecret: string;
  readonly jwtExpiration: string;
  readonly orderPendingTtl: string;
  readonly bankName: string;
  readonly bankAccountHolder: string;
  readonly bankAccountNumber: string;
  readonly midtransServerKey: string;
  readonly midtransClientKey: string;
  readonly midtransIsProduction: boolean;
  readonly firebaseProjectId: string;
  readonly storagePath: string;
  readonly paymentMaxUpload: number;
  readonly rateLimitEnabled: boolean;
  readonly trustProxyHops: number;
  readonly rateLimitWindowSeconds: number;
  readonly rateLimitAuthMax: number;
  readonly rateLimitUploadMax: number;
  readonly rateLimitOrderMax: number;
  readonly rateLimitPublicMax: number;
  readonly rateLimitGeneralMax: number;
}

export class EnvironmentValidationError extends Error {
  readonly issues: readonly string[];

  constructor(issues: readonly string[]) {
    super(`Invalid environment configuration:\n- ${issues.join('\n- ')}`);
    this.name = 'EnvironmentValidationError';
    this.issues = issues;
  }
}

export function parseDatabaseName(databaseUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(databaseUrl);
  } catch {
    throw new EnvironmentValidationError(['DATABASE_URL must be a valid MySQL connection URL']);
  }

  if (parsed.protocol !== 'mysql:') {
    throw new EnvironmentValidationError(['DATABASE_URL must use the mysql:// scheme']);
  }
  if (parsed.hostname.length === 0) {
    throw new EnvironmentValidationError(['DATABASE_URL must include a database host']);
  }

  let name: string;
  try {
    name = decodeURIComponent(parsed.pathname.replace(/^\//, ''));
  } catch {
    throw new EnvironmentValidationError(['DATABASE_URL contains an invalid database name']);
  }

  if (name.length === 0 || name.includes('/')) {
    throw new EnvironmentValidationError(['DATABASE_URL must include a single database name']);
  }

  return name;
}

function assertDatabaseAllowed(databaseName: string, nodeEnv: NodeEnv): void {
  const normalized = databaseName.toLowerCase();

  if (normalized === 'concert_app') {
    throw new EnvironmentValidationError([
      'DATABASE_URL must not use the existing Go application database "concert_app"',
    ]);
  }
  if (SYSTEM_DATABASES.has(normalized)) {
    throw new EnvironmentValidationError([
      `DATABASE_URL must not use the system database "${databaseName}"`,
    ]);
  }

  if (nodeEnv === 'development' && databaseName !== DEVELOPMENT_DATABASE) {
    throw new EnvironmentValidationError([
      `DATABASE_URL must use the dedicated development database "${DEVELOPMENT_DATABASE}"`,
    ]);
  }
  if (nodeEnv === 'test' && databaseName !== TEST_DATABASE) {
    throw new EnvironmentValidationError([
      `DATABASE_URL must use the dedicated test database "${TEST_DATABASE}"`,
    ]);
  }
  if (nodeEnv === 'production') {
    if (!databaseName.startsWith('concert_express_')) {
      throw new EnvironmentValidationError([
        'DATABASE_URL must use a dedicated database whose name starts with "concert_express_"',
      ]);
    }
    if (databaseName.endsWith('_dev') || databaseName.endsWith('_test')) {
      throw new EnvironmentValidationError([
        'DATABASE_URL must not use a development or test database in production',
      ]);
    }
  }
}

/**
 * Validates raw environment variables and returns a typed, immutable config.
 *
 * This function is pure with respect to the process environment so it can be
 * tested without loading `.env`, starting a server, or touching a database.
 * Error messages never include secret or connection-string values.
 */
export function loadEnv(source: Record<string, string | undefined> = process.env): Env {
  if (source.NODE_ENV === 'production' && (source.FRONTEND_ORIGIN === undefined || source.FRONTEND_ORIGIN.trim() === '')) {
    throw new EnvironmentValidationError(['FRONTEND_ORIGIN is required in production']);
  }
  const result = rawEnvSchema.safeParse(source);
  if (!result.success) {
    const issues = result.error.issues.map((issue) => {
      const path = issue.path.length > 0 ? issue.path.join('.') : 'environment';
      return `${path}: ${issue.message}`;
    });
    throw new EnvironmentValidationError(issues);
  }

  const raw = result.data;
  if (raw.NODE_ENV === 'production' && !isAbsolute(raw.STORAGE_PATH)) {
    throw new EnvironmentValidationError(['STORAGE_PATH must be an absolute persistent path in production']);
  }
  const databaseName = parseDatabaseName(raw.DATABASE_URL);
  const frontendOrigin = parseFrontendOrigin(raw.FRONTEND_ORIGIN);
  assertDatabaseAllowed(databaseName, raw.NODE_ENV);

  return Object.freeze({
    nodeEnv: raw.NODE_ENV,
    port: raw.PORT,
    databaseUrl: raw.DATABASE_URL,
    databaseName,
    frontendOrigin,
    jwtSecret: raw.JWT_SECRET,
    jwtExpiration: raw.JWT_EXPIRATION,
    orderPendingTtl: raw.ORDER_PENDING_TTL,
    bankName: raw.BANK_NAME,
    bankAccountHolder: raw.BANK_ACCOUNT_HOLDER,
    bankAccountNumber: raw.BANK_ACCOUNT_NUMBER,
    midtransServerKey: raw.MIDTRANS_SERVER_KEY,
    midtransClientKey: raw.MIDTRANS_CLIENT_KEY,
    midtransIsProduction: raw.MIDTRANS_IS_PRODUCTION === 'true',
    firebaseProjectId: raw.FIREBASE_PROJECT_ID,
    storagePath: raw.STORAGE_PATH,
    paymentMaxUpload: raw.PAYMENT_MAX_UPLOAD,
    rateLimitEnabled: raw.RATE_LIMIT_ENABLED === undefined ? raw.NODE_ENV === 'production' : raw.RATE_LIMIT_ENABLED === 'true',
    trustProxyHops: raw.TRUST_PROXY_HOPS,
    rateLimitWindowSeconds: raw.RATE_LIMIT_WINDOW_SECONDS,
    rateLimitAuthMax: raw.RATE_LIMIT_AUTH_MAX,
    rateLimitUploadMax: raw.RATE_LIMIT_UPLOAD_MAX,
    rateLimitOrderMax: raw.RATE_LIMIT_ORDER_MAX,
    rateLimitPublicMax: raw.RATE_LIMIT_PUBLIC_MAX,
    rateLimitGeneralMax: raw.RATE_LIMIT_GENERAL_MAX,
  });
}
