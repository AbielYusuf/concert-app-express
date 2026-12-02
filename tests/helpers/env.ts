import { loadEnv, type Env } from '../../src/config/env.js';

/** Deterministic high-entropy test secret; never used outside tests. */
export const TEST_JWT_SECRET =
  'f3b1c9d7a2e64805b7c4d1e9f2a6358c1d4e7b0a9c2f5e8d3b6a1c4f7e0d9b2a';

export const TEST_DATABASE_URL =
  'mysql://test_user:test_password@127.0.0.1:3309/concert_express_test';

export function rawTestEnv(
  overrides: Record<string, string | undefined> = {},
): Record<string, string | undefined> {
  return {
    NODE_ENV: 'test',
    PORT: '8081',
    DATABASE_URL: TEST_DATABASE_URL,
    FRONTEND_ORIGIN: 'http://localhost:5173',
    JWT_SECRET: TEST_JWT_SECRET,
    JWT_EXPIRATION: '24h',
    BANK_NAME: '',
    BANK_ACCOUNT_HOLDER: '',
    BANK_ACCOUNT_NUMBER: '',
    STORAGE_PATH: 'storage/payment-proofs',
    PAYMENT_MAX_UPLOAD: '5242880',
    RATE_LIMIT_ENABLED: 'false',
    TRUST_PROXY_HOPS: '0',
    ...overrides,
  };
}

export function testEnv(overrides: Record<string, string | undefined> = {}): Env {
  return loadEnv(rawTestEnv(overrides));
}
