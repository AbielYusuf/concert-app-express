import { describe, expect, it } from 'vitest';
import {
  EnvironmentValidationError,
  loadEnv,
  type Env,
} from '../src/config/env.js';
import { rawTestEnv, TEST_JWT_SECRET } from './helpers/env.js';

function expectEnvError(
  source: Record<string, string | undefined>,
): EnvironmentValidationError {
  try {
    loadEnv(source);
  } catch (error) {
    expect(error).toBeInstanceOf(EnvironmentValidationError);
    return error as EnvironmentValidationError;
  }
  throw new Error('expected environment validation to fail');
}

describe('environment configuration', () => {
  it('loads a valid test configuration', () => {
    const env: Env = loadEnv(rawTestEnv());

    expect(env.nodeEnv).toBe('test');
    expect(env.port).toBe(8081);
    expect(env.databaseName).toBe('concert_express_test');
    expect(env.frontendOrigin).toBe('http://localhost:5173');
    expect(env.jwtSecret).toBe(TEST_JWT_SECRET);
    expect(env.jwtExpiration).toBe('24h');
    expect(env.paymentMaxUpload).toBe(5_242_880);
    expect(Object.isFrozen(env)).toBe(true);
  });

  it('accepts compound Go-style durations using the startup parser contract', () => {
    const env = loadEnv(rawTestEnv({ JWT_EXPIRATION: '1h30m', ORDER_PENDING_TTL: '1h30m500ms' }));
    expect(env.jwtExpiration).toBe('1h30m');
    expect(env.orderPendingTtl).toBe('1h30m500ms');
    expectEnvError(rawTestEnv({ JWT_EXPIRATION: '500ms' }));
    expectEnvError(rawTestEnv({ ORDER_PENDING_TTL: '0s' }));
  });

  it('applies safe non-sensitive development defaults', () => {
    const env = loadEnv(
      rawTestEnv({
        PORT: undefined,
        JWT_EXPIRATION: undefined,
        BANK_NAME: undefined,
        BANK_ACCOUNT_HOLDER: undefined,
        BANK_ACCOUNT_NUMBER: undefined,
        STORAGE_PATH: undefined,
        PAYMENT_MAX_UPLOAD: undefined,
      }),
    );

    expect(env.port).toBe(8080);
    expect(env.jwtExpiration).toBe('24h');
    expect(env.bankName).toBe('');
    expect(env.bankAccountHolder).toBe('');
    expect(env.bankAccountNumber).toBe('');
    expect(env.storagePath).toBe('storage/payment-proofs');
    expect(env.paymentMaxUpload).toBe(5_242_880);
  });

  it('rejects missing required configuration', () => {
    const error = expectEnvError({});
    const message = error.message;

    expect(message).toContain('DATABASE_URL');
    expect(message).toContain('JWT_SECRET');
  });

  it('rejects a missing DATABASE_URL', () => {
    const error = expectEnvError(rawTestEnv({ DATABASE_URL: undefined }));
    expect(error.message).toContain('DATABASE_URL');
  });

  it('rejects a missing JWT_SECRET', () => {
    const error = expectEnvError(rawTestEnv({ JWT_SECRET: undefined }));
    expect(error.message).toContain('JWT_SECRET');
  });

  it('rejects a JWT secret shorter than 32 characters', () => {
    const error = expectEnvError(rawTestEnv({ JWT_SECRET: 'too-short' }));
    expect(error.message).toContain('at least 32 characters');
  });

  it('rejects known placeholder JWT secrets', () => {
    for (const secret of [
      'change-this-to-a-random-secret-at-least-32-characters',
      'replace-with-a-random-64-character-secret-value',
      'your-secret-key-that-is-long-enough-for-validation',
    ]) {
      const error = expectEnvError(rawTestEnv({ JWT_SECRET: secret }));
      expect(error.message).toContain('placeholder');
    }
  });

  it('rejects low-entropy JWT secrets', () => {
    const error = expectEnvError(rawTestEnv({ JWT_SECRET: 'a'.repeat(64) }));
    expect(error.message).toContain('low-entropy');
  });

  it('rejects a malformed DATABASE_URL', () => {
    const error = expectEnvError(rawTestEnv({ DATABASE_URL: 'not-a-url' }));
    expect(error.message).toContain('valid MySQL connection URL');
  });

  it('rejects DATABASE_URL schemes other than mysql', () => {
    const error = expectEnvError(
      rawTestEnv({
        DATABASE_URL: 'postgresql://user:password@127.0.0.1:5432/concert_express_test',
      }),
    );
    expect(error.message).toContain('mysql://');
  });

  it('rejects the existing Go application database in every environment', () => {
    for (const nodeEnv of ['development', 'test', 'production']) {
      const error = expectEnvError(
        rawTestEnv({
          NODE_ENV: nodeEnv,
          DATABASE_URL: 'mysql://user:password@127.0.0.1:3307/concert_app',
          STORAGE_PATH: process.platform === 'win32' ? 'C:\\concert-proofs' : '/var/lib/concert-proofs',
        }),
      );
      expect(error.message).toContain('concert_app');
    }
  });

  it('rejects system databases', () => {
    for (const database of ['mysql', 'information_schema', 'performance_schema', 'sys']) {
      const error = expectEnvError(
        rawTestEnv({
          DATABASE_URL: `mysql://user:password@127.0.0.1:3307/${database}`,
        }),
      );
      expect(error.message.toLowerCase()).toContain('system database');
    }
  });

  it('requires concert_express_dev in development', () => {
    const error = expectEnvError(
      rawTestEnv({
        NODE_ENV: 'development',
        DATABASE_URL: 'mysql://user:password@127.0.0.1:3307/concert_express_test',
      }),
    );
    expect(error.message).toContain('concert_express_dev');
  });

  it('requires concert_express_test in test', () => {
    const error = expectEnvError(
      rawTestEnv({
        NODE_ENV: 'test',
        DATABASE_URL: 'mysql://user:password@127.0.0.1:3307/concert_express_dev',
        STORAGE_PATH: process.platform === 'win32' ? 'C:\\concert-proofs' : '/var/lib/concert-proofs',
      }),
    );
    expect(error.message).toContain('concert_express_test');
    const mixedCase = expectEnvError(rawTestEnv({ DATABASE_URL: 'mysql://user:password@127.0.0.1:3309/Concert_Express_Test' }));
    expect(mixedCase.message).toContain('concert_express_test');
  });

  it('accepts a dedicated production database and rejects dev/test databases', () => {
    const env = loadEnv(
      rawTestEnv({
        NODE_ENV: 'production',
        DATABASE_URL: 'mysql://user:password@127.0.0.1:3307/concert_express_prod',
        STORAGE_PATH: process.platform === 'win32' ? 'C:\\concert-proofs' : '/var/lib/concert-proofs',
      }),
    );
    expect(env.databaseName).toBe('concert_express_prod');

    const error = expectEnvError(
      rawTestEnv({
        NODE_ENV: 'production',
        DATABASE_URL: 'mysql://user:password@127.0.0.1:3307/concert_express_dev',
        STORAGE_PATH: process.platform === 'win32' ? 'C:\\concert-proofs' : '/var/lib/concert-proofs',
      }),
    );
    expect(error.message).toContain('development or test database');
  });

  it('rejects invalid ports', () => {
    for (const port of ['0', '70000', 'abc']) {
      const error = expectEnvError(rawTestEnv({ PORT: port }));
      expect(error.message).toContain('PORT');
    }
  });

  it('rejects an invalid frontend origin', () => {
    const error = expectEnvError(rawTestEnv({ FRONTEND_ORIGIN: 'not-an-origin' }));
    expect(error.message).toContain('FRONTEND_ORIGIN');
  });

  it('normalizes a trailing slash and rejects non-origin frontend URLs', () => {
    expect(loadEnv(rawTestEnv({ FRONTEND_ORIGIN: 'https://app.example.com/' })).frontendOrigin).toBe('https://app.example.com');
    for (const value of ['https://app.example.com/path', 'https://user:pass@app.example.com', 'https://app.example.com?x=1']) {
      expectEnvError(rawTestEnv({ FRONTEND_ORIGIN: value }));
    }
  });

  it('requires an explicit frontend origin in production', () => {
    const error = expectEnvError(rawTestEnv({ NODE_ENV: 'production', DATABASE_URL: 'mysql://user:password@127.0.0.1:3309/concert_express_prod', FRONTEND_ORIGIN: undefined }));
    expect(error.message).toContain('FRONTEND_ORIGIN');
  });

  it('defaults rate limiting off for tests and on for production', () => {
    expect(loadEnv(rawTestEnv()).rateLimitEnabled).toBe(false);
    const production = loadEnv(rawTestEnv({
      NODE_ENV: 'production',
      DATABASE_URL: 'mysql://user:password@127.0.0.1:3309/concert_express_prod',
      STORAGE_PATH: process.platform === 'win32' ? 'C:\\concert-proofs' : '/var/lib/concert-proofs',
      RATE_LIMIT_ENABLED: undefined,
    }));
    expect(production.rateLimitEnabled).toBe(true);
    expect(production.trustProxyHops).toBe(0);
  });

  it('rejects unsafe trusted proxy hop configuration', () => {
    expectEnvError(rawTestEnv({ TRUST_PROXY_HOPS: '-1' }));
    expectEnvError(rawTestEnv({ TRUST_PROXY_HOPS: '11' }));
  });

  it('requires an absolute persistent storage path in production', () => {
    const error = expectEnvError(rawTestEnv({ NODE_ENV: 'production', DATABASE_URL: 'mysql://user:password@127.0.0.1:3309/concert_express_prod', STORAGE_PATH: 'storage/payment-proofs' }));
    expect(error.message).toContain('STORAGE_PATH');
  });

  it('rejects an invalid upload limit', () => {
    const error = expectEnvError(rawTestEnv({ PAYMENT_MAX_UPLOAD: '0' }));
    expect(error.message).toContain('PAYMENT_MAX_UPLOAD');
  });

  it('never includes the database password in validation errors', () => {
    const password = 'db-password-should-never-leak';
    const error = expectEnvError(
      rawTestEnv({
        DATABASE_URL: `mysql://user:${password}@127.0.0.1:3307/concert_app`,
      }),
    );

    expect(error.message).not.toContain(password);
  });

  it('never includes the rejected JWT value in validation errors', () => {
    const secret = 'short-but-secret-value';
    const error = expectEnvError(rawTestEnv({ JWT_SECRET: secret }));

    expect(error.message).not.toContain(secret);
  });
});
