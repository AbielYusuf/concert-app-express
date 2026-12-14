import jwt from 'jsonwebtoken';
import { AppError } from '../../utils/app-error.js';

const FIREBASE_CERTS_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';

export interface GoogleUserProfile {
  email: string;
  name: string;
}

export interface GoogleOAuthVerifier {
  readonly configured: boolean;
  verify(firebaseToken: string): Promise<GoogleUserProfile>;
}

export class FirebaseAuthVerifier implements GoogleOAuthVerifier {
  readonly configured: boolean;
  private readonly firebaseProjectId: string;
  private readonly fetchImpl: typeof fetch;
  private cachedCerts: Record<string, string> | null = null;
  private cachedCertsExpiresAt = 0;

  constructor(firebaseProjectId: string, fetchImpl: typeof fetch = fetch) {
    this.firebaseProjectId = firebaseProjectId.trim();
    this.configured = this.firebaseProjectId.length > 0;
    this.fetchImpl = fetchImpl;
  }

  private async getCerts(): Promise<Record<string, string>> {
    const now = Date.now();
    if (this.cachedCerts && now < this.cachedCertsExpiresAt) {
      return this.cachedCerts;
    }
    let response: Response;
    try {
      response = await this.fetchImpl(FIREBASE_CERTS_URL, {
        headers: { Accept: 'application/json' },
      });
    } catch {
      throw new AppError('unable to fetch firebase signing certificates', 502);
    }
    const certs = (await response.json().catch(() => null)) as Record<string, string> | null;
    if (!response.ok || !certs || typeof certs !== 'object') {
      throw new AppError('unable to fetch firebase signing certificates', 502);
    }
    const cacheControl = response.headers.get('cache-control') || '';
    const maxAgeMatch = /max-age=(\d+)/i.exec(cacheControl);
    const maxAgeSec = maxAgeMatch ? Number(maxAgeMatch[1]) : 3600;
    this.cachedCerts = certs;
    this.cachedCertsExpiresAt = now + Math.max(60, maxAgeSec) * 1000;
    return certs;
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

    const certs = await this.getCerts();
    const cert = certs[decoded.header.kid];
    if (!cert) {
      throw new AppError('unknown firebase token signing key', 401);
    }

    let verified: jwt.JwtPayload | string;
    try {
      verified = jwt.verify(cleanToken, cert, {
        algorithms: ['RS256'],
        audience: this.firebaseProjectId,
        issuer: `https://securetoken.google.com/${this.firebaseProjectId}`,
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
