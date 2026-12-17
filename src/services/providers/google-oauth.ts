import { createPublicKey, type JsonWebKey } from 'node:crypto';
import https from 'node:https';
import jwt from 'jsonwebtoken';
import { AppError } from '../../utils/app-error.js';
import { logger } from '../../utils/logger.js';

const FIREBASE_CERTS_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';
const FIREBASE_JWK_URL =
  'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';
const CERT_FETCH_TIMEOUT_MS = 6_000;
const MAX_CERT_RESPONSE_BYTES = 256 * 1024;

export interface GoogleUserProfile {
  email: string;
  name: string;
}

export interface GoogleOAuthVerifier {
  readonly configured: boolean;
  verify(firebaseToken: string): Promise<GoogleUserProfile>;
  warmUp?(): Promise<void>;
}

interface CertFetchResult {
  certs: Record<string, string>;
  maxAgeSec: number;
}

interface RawHttpResult {
  status: number;
  cacheControl: string;
  body: unknown;
}

function parseMaxAgeSeconds(cacheControl: string): number {
  const match = /max-age=(\d+)/i.exec(cacheControl);
  const parsed = match ? Number(match[1]) : 3600;
  return Number.isFinite(parsed) && parsed > 0 ? Math.max(60, parsed) : 3600;
}

function describeError(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const coded = error as Error & { code?: unknown; cause?: unknown };
  const parts: string[] = [];
  if (typeof coded.code === 'string' && coded.code) parts.push(coded.code);
  if (error.message) parts.push(error.message);
  if (coded.cause instanceof Error) {
    const causeCoded = coded.cause as Error & { code?: unknown };
    const causeParts = [
      typeof causeCoded.code === 'string' ? causeCoded.code : '',
      coded.cause.message,
    ].filter(Boolean);
    if (causeParts.length > 0) parts.push(`cause=${causeParts.join(': ')}`);
  }
  return parts.join(' | ') || 'unknown error';
}

function parseX509Certs(payload: unknown): Record<string, string> | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const certs: Record<string, string> = {};
  for (const [kid, pem] of Object.entries(payload)) {
    if (typeof pem === 'string' && pem.includes('-----BEGIN ')) {
      certs[kid] = pem;
    }
  }
  return Object.keys(certs).length > 0 ? certs : null;
}

function parseJwkCerts(payload: unknown): Record<string, string> | null {
  if (!payload || typeof payload !== 'object') return null;
  const keys = (payload as { keys?: unknown }).keys;
  if (!Array.isArray(keys)) return null;
  const certs: Record<string, string> = {};
  for (const entry of keys) {
    if (!entry || typeof entry !== 'object') continue;
    const jwk = entry as JsonWebKey & { kid?: unknown };
    if (typeof jwk.kid !== 'string' || !jwk.kid) continue;
    try {
      const pem = createPublicKey({ key: jwk, format: 'jwk' })
        .export({ type: 'spki', format: 'pem' })
        .toString();
      certs[jwk.kid] = pem;
    } catch {
      // Skip malformed JWK entry and continue parsing remaining keys.
    }
  }
  return Object.keys(certs).length > 0 ? certs : null;
}

function httpsGetJsonIPv4(url: string, timeoutMs: number): Promise<RawHttpResult> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      fn();
    };

    const req = https.get(
      url,
      {
        family: 4,
        timeout: timeoutMs,
        headers: {
          Accept: 'application/json',
          'User-Agent': 'zfest-backend/1.0',
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        let totalBytes = 0;

        res.on('data', (chunk: Buffer) => {
          totalBytes += chunk.length;
          if (totalBytes > MAX_CERT_RESPONSE_BYTES) {
            req.destroy(new Error('certificate response exceeded max size'));
            return;
          }
          chunks.push(chunk);
        });

        res.on('error', (error) => {
          finish(() => reject(error));
        });

        res.on('end', () => {
          const status = res.statusCode ?? 0;
          const rawCacheControl = res.headers['cache-control'];
          const cacheControl = Array.isArray(rawCacheControl)
            ? rawCacheControl.join(', ')
            : (rawCacheControl ?? '');
          let body: unknown = null;
          try {
            body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          } catch {
            body = null;
          }
          finish(() => resolve({ status, cacheControl, body }));
        });
      },
    );

    req.on('timeout', () => {
      req.destroy(new Error(`IPv4 HTTPS request timed out after ${timeoutMs}ms`));
    });
    req.on('error', (error) => {
      finish(() => reject(error));
    });
  });
}

export class FirebaseAuthVerifier implements GoogleOAuthVerifier {
  readonly configured: boolean;
  private readonly firebaseProjectId: string;
  private readonly fetchImpl: typeof fetch;
  private readonly usesDefaultFetch: boolean;
  private cachedCerts: Record<string, string> | null = null;
  private cachedCertsExpiresAt = 0;
  private pendingFetch: Promise<Record<string, string>> | null = null;

  constructor(firebaseProjectId: string, fetchImpl?: typeof fetch) {
    this.firebaseProjectId = firebaseProjectId.trim();
    this.configured = this.firebaseProjectId.length > 0;
    this.usesDefaultFetch = fetchImpl === undefined;
    this.fetchImpl = fetchImpl ?? fetch;
  }

  private async fetchWithFetchImpl(url: string): Promise<RawHttpResult> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), CERT_FETCH_TIMEOUT_MS);
    timer.unref?.();
    try {
      const response = await this.fetchImpl(url, {
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
      const body = await response.json().catch(() => null);
      return {
        status: response.status,
        cacheControl: response.headers.get('cache-control') || '',
        body,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  private async fetchRemoteCerts(): Promise<CertFetchResult> {
    type Attempt = {
      label: string;
      url: string;
      format: 'x509' | 'jwk';
      transport: 'ipv4' | 'fetch';
    };

    const attempts: Attempt[] = this.usesDefaultFetch
      ? [
          // Prefer IPv4 first on Windows/dual-stack networks where Google's IPv6 AAAA records
          // can blackhole/timeout under Node undici, then fall back to default fetch and JWK.
          { label: 'x509-ipv4', url: FIREBASE_CERTS_URL, format: 'x509', transport: 'ipv4' },
          { label: 'x509-fetch', url: FIREBASE_CERTS_URL, format: 'x509', transport: 'fetch' },
          { label: 'jwk-ipv4', url: FIREBASE_JWK_URL, format: 'jwk', transport: 'ipv4' },
          { label: 'jwk-fetch', url: FIREBASE_JWK_URL, format: 'jwk', transport: 'fetch' },
        ]
      : [
          { label: 'x509-fetch-1', url: FIREBASE_CERTS_URL, format: 'x509', transport: 'fetch' },
          { label: 'x509-fetch-2', url: FIREBASE_CERTS_URL, format: 'x509', transport: 'fetch' },
          { label: 'jwk-fetch', url: FIREBASE_JWK_URL, format: 'jwk', transport: 'fetch' },
        ];

    const failures: string[] = [];

    for (const attempt of attempts) {
      try {
        const result =
          attempt.transport === 'ipv4'
            ? await httpsGetJsonIPv4(attempt.url, CERT_FETCH_TIMEOUT_MS)
            : await this.fetchWithFetchImpl(attempt.url);

        if (result.status < 200 || result.status >= 300) {
          const reason = `HTTP ${result.status}`;
          failures.push(`${attempt.label}: ${reason}`);
          logger.warn('firebase_certs_attempt_failed', { attempt: attempt.label, reason });
          continue;
        }

        const certs =
          attempt.format === 'x509'
            ? parseX509Certs(result.body)
            : parseJwkCerts(result.body);

        if (!certs) {
          const reason = 'invalid certificate payload';
          failures.push(`${attempt.label}: ${reason}`);
          logger.warn('firebase_certs_attempt_failed', { attempt: attempt.label, reason });
          continue;
        }

        return {
          certs,
          maxAgeSec: parseMaxAgeSeconds(result.cacheControl),
        };
      } catch (error) {
        const reason = describeError(error);
        failures.push(`${attempt.label}: ${reason}`);
        logger.warn('firebase_certs_attempt_failed', { attempt: attempt.label, reason });
      }
    }

    logger.error('firebase_certs_fetch_failed', { attempts: failures });
    throw new AppError('unable to fetch firebase signing certificates', 502);
  }

  private async getCerts(forceRefresh = false): Promise<{ certs: Record<string, string>; fromCache: boolean }> {
    const now = Date.now();
    if (!forceRefresh && this.cachedCerts && now < this.cachedCertsExpiresAt) {
      return { certs: this.cachedCerts, fromCache: true };
    }

    if (!this.pendingFetch) {
      this.pendingFetch = this.fetchRemoteCerts()
        .then(({ certs, maxAgeSec }) => {
          this.cachedCerts = certs;
          this.cachedCertsExpiresAt = Date.now() + maxAgeSec * 1000;
          return certs;
        })
        .finally(() => {
          this.pendingFetch = null;
        });
    }

    try {
      const certs = await this.pendingFetch;
      return { certs, fromCache: false };
    } catch (error) {
      if (this.cachedCerts) {
        logger.warn('firebase_certs_using_stale_cache', { reason: describeError(error) });
        return { certs: this.cachedCerts, fromCache: true };
      }
      throw error;
    }
  }

  async warmUp(): Promise<void> {
    if (!this.configured) return;
    try {
      await this.getCerts();
      logger.info('firebase_certs_warmed', { keyCount: Object.keys(this.cachedCerts ?? {}).length });
    } catch (error) {
      logger.warn('firebase_certs_warmup_failed', { reason: describeError(error) });
    }
  }

  async verify(firebaseToken: string): Promise<GoogleUserProfile> {
    if (!this.configured) {
      throw new AppError('firebase auth is not configured', 503);
    }
    const cleanToken = firebaseToken.trim();
    if (!cleanToken) {
      throw new AppError('firebase token is required', 400);
    }

    const decoded = jwt.decode(cleanToken, { complete: true });
    if (!decoded || typeof decoded === 'string' || !decoded.header?.kid || decoded.header.alg !== 'RS256') {
      throw new AppError('invalid firebase token', 401);
    }

    const kid = decoded.header.kid;
    let { certs, fromCache } = await this.getCerts();
    let cert = certs[kid];
    if (!cert && fromCache) {
      // Google may have rotated signing keys; force a single refresh before rejecting.
      const refreshed = await this.getCerts(true);
      certs = refreshed.certs;
      cert = certs[kid];
    }
    if (!cert) {
      throw new AppError('unknown firebase token signing key', 401);
    }

    let verified: jwt.JwtPayload | string;
    try {
      verified = jwt.verify(cleanToken, cert, {
        algorithms: ['RS256'],
        audience: this.firebaseProjectId,
        issuer: `https://securetoken.google.com/${this.firebaseProjectId}`,
        clockTolerance: 60,
      });
    } catch {
      throw new AppError('invalid or expired firebase token', 401);
    }

    if (typeof verified === 'string' || typeof verified.sub !== 'string' || !verified.sub) {
      throw new AppError('invalid firebase token payload', 401);
    }
    const email = typeof verified.email === 'string' ? verified.email.trim().toLowerCase() : '';
    if (!email) {
      throw new AppError('firebase token missing email', 401);
    }
    if (verified.email_verified === false) {
      throw new AppError('google email is not verified', 401);
    }

    const rawName = typeof verified.name === 'string' ? verified.name.trim() : '';
    const fallbackName = email.split('@')[0] || 'Z FEST Member';
    return {
      email,
      name: (rawName || fallbackName).slice(0, 150),
    };
  }
}
