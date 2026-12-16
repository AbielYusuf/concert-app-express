import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { AppError } from '../utils/app-error.js';
import type { AuthUser, StoredUser, UserRepository } from '../types/auth.types.js';
import type { GoogleOAuthVerifier, GoogleUserProfile } from './providers/google-oauth.js';

const { sign, verify } = jwt;

const BCRYPT_COST = 10;
const RESET_CODE_TTL_MS = 15 * 60 * 1000;
const RESET_CODE_MAX_ATTEMPTS = 5;
const ROLES = ['customer', 'admin'] as const;
export type Role = (typeof ROLES)[number];

export interface TokenService {
  readonly ttlSeconds: number;
  generate(userId: bigint, role: Role): string;
  parse(token: string): AuthClaims;
}

export interface AuthClaims {
  user_id: number;
  role: Role;
  iat: number;
  exp: number;
}

function normalizeEmail(email: string): string { return email.trim().toLowerCase(); }
function validEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}
function validRole(role: unknown): role is Role { return role === 'customer' || role === 'admin'; }
function asAuthUser(user: StoredUser): AuthUser { return { id: user.id, name: user.name, email: user.email, role: user.role }; }

export function createTokenService(secret: string, ttlSeconds: number): TokenService {
  return {
    ttlSeconds,
    generate(userId, role) {
      if (userId > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('user id exceeds JWT safe integer range');
      return sign({ user_id: Number(userId), role }, secret, { algorithm: 'HS256', expiresIn: ttlSeconds });
    },
    parse(token) {
      const payload = verify(token, secret, { algorithms: ['HS256'] });
      if (typeof payload === 'string' || !validRole(payload.role) || typeof payload.user_id !== 'number' || !Number.isSafeInteger(payload.user_id) || payload.user_id <= 0 || typeof payload.iat !== 'number' || typeof payload.exp !== 'number') {
        throw new Error('invalid token');
      }
      return { user_id: payload.user_id, role: payload.role, iat: payload.iat, exp: payload.exp };
    },
  };
}

export class AuthService {
  private readonly resetCodes = new Map<
    string,
    { userId: bigint; codeHash: Buffer; expiresAt: number; attempts: number }
  >();

  constructor(
    private readonly users: UserRepository,
    private readonly tokens: TokenService,
    private readonly googleVerifier?: GoogleOAuthVerifier,
    private readonly exposeDevResetCode = false,
  ) {}
  get tokenService(): TokenService { return this.tokens; }

  providers() {
    return {
      google: {
        enabled: Boolean(this.googleVerifier?.configured),
      },
    };
  }

  async register(name: string, email: string, password: string): Promise<{ user: AuthUser; token: string }> {
    const cleanName = name.trim();
    const cleanEmail = normalizeEmail(email);
    if (!cleanName || [...cleanName].length > 150 || !validEmail(cleanEmail) || [...password].length < 8 || Buffer.byteLength(password, 'utf8') > 72) {
      throw new AppError('invalid registration data', 400);
    }
    if (await this.users.countByEmail(cleanEmail) > 0) throw new AppError('email already registered', 409);
    const passwordHash = await bcrypt.hash(password, BCRYPT_COST);
    try {
      const user = await this.users.create({ name: cleanName, email: cleanEmail, passwordHash, role: 'customer' });
      return { user: asAuthUser(user), token: this.tokens.generate(user.id, user.role) };
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw error;
    }
  }

  async login(email: string, password: string): Promise<{ user: AuthUser; token: string }> {
    if (Buffer.byteLength(password, 'utf8') > 72) throw new AppError('invalid credentials', 401);
    const user = await this.users.findByEmail(normalizeEmail(email));
    if (user === null || user.deletedAt !== null || !validRole(user.role) || !(await bcrypt.compare(password, user.passwordHash))) {
      throw new AppError('invalid credentials', 401);
    }
    return { user: asAuthUser(user), token: this.tokens.generate(user.id, user.role) };
  }

  async currentUser(id: bigint): Promise<AuthUser> {
    const user = await this.users.findById(id);
    if (user === null || user.deletedAt !== null) throw new AppError('user not found', 404);
    return asAuthUser(user);
  }

  async updateProfile(id: bigint, name: string, email: string): Promise<AuthUser> {
    const cleanName = name.trim();
    const cleanEmail = normalizeEmail(email);
    if (!cleanName || [...cleanName].length > 150 || !validEmail(cleanEmail)) {
      throw new AppError('invalid profile data', 400);
    }
    const existing = await this.users.findById(id);
    if (existing === null || existing.deletedAt !== null) throw new AppError('user not found', 404);
    if (cleanEmail !== existing.email && (await this.users.countByEmail(cleanEmail)) > 0) {
      throw new AppError('email already registered', 409);
    }
    if (!this.users.updateProfile) {
      throw new AppError('profile update is not supported', 501);
    }
    const updated = await this.users.updateProfile(id, { name: cleanName, email: cleanEmail });
    if (updated === null || updated.deletedAt !== null) throw new AppError('user not found', 404);
    return asAuthUser(updated);
  }

  async changePassword(id: bigint, currentPassword: string, newPassword: string): Promise<void> {
    if (
      Buffer.byteLength(currentPassword, 'utf8') > 72 ||
      [...newPassword].length < 8 ||
      Buffer.byteLength(newPassword, 'utf8') > 72
    ) {
      throw new AppError('new password must be between 8 and 72 characters', 400);
    }
    const existing = await this.users.findById(id);
    if (existing === null || existing.deletedAt !== null) throw new AppError('user not found', 404);
    const valid = await bcrypt.compare(currentPassword, existing.passwordHash);
    if (!valid) {
      throw new AppError('current password is incorrect', 401);
    }
    if (!this.users.updatePassword) {
      throw new AppError('password update is not supported', 501);
    }
    const passwordHash = await bcrypt.hash(newPassword, BCRYPT_COST);
    const ok = await this.users.updatePassword(id, passwordHash);
    if (!ok) throw new AppError('user not found', 404);
  }

  async requestPasswordReset(
    email: string,
  ): Promise<{ sent: boolean; expires_in_minutes: number; dev_reset_code?: string }> {
    const cleanEmail = normalizeEmail(email);
    if (!validEmail(cleanEmail)) {
      throw new AppError('invalid email address', 400);
    }
    const now = Date.now();
    for (const [key, entry] of this.resetCodes) {
      if (entry.expiresAt <= now) this.resetCodes.delete(key);
    }
    const existing = await this.users.findByEmail(cleanEmail);
    if (existing === null || existing.deletedAt !== null) {
      return { sent: true, expires_in_minutes: 15 };
    }
    const code = String(randomInt(100_000, 1_000_000));
    const codeHash = createHash('sha256').update(code).digest();
    this.resetCodes.set(cleanEmail, {
      userId: existing.id,
      codeHash,
      expiresAt: now + RESET_CODE_TTL_MS,
      attempts: 0,
    });
    return {
      sent: true,
      expires_in_minutes: 15,
      ...(this.exposeDevResetCode ? { dev_reset_code: code } : {}),
    };
  }

  async resetPassword(email: string, code: string, newPassword: string): Promise<void> {
    const cleanEmail = normalizeEmail(email);
    const cleanCode = code.trim();
    if (!validEmail(cleanEmail) || !/^\d{6}$/.test(cleanCode)) {
      throw new AppError('invalid or expired reset code', 400);
    }
    if ([...newPassword].length < 8 || Buffer.byteLength(newPassword, 'utf8') > 72) {
      throw new AppError('new password must be between 8 and 72 characters', 400);
    }
    const entry = this.resetCodes.get(cleanEmail);
    if (entry === undefined || entry.expiresAt <= Date.now()) {
      this.resetCodes.delete(cleanEmail);
      throw new AppError('invalid or expired reset code', 400);
    }
    if (entry.attempts >= RESET_CODE_MAX_ATTEMPTS) {
      this.resetCodes.delete(cleanEmail);
      throw new AppError('too many invalid reset attempts, please request a new code', 429);
    }
    const candidateHash = createHash('sha256').update(cleanCode).digest();
    if (candidateHash.length !== entry.codeHash.length || !timingSafeEqual(candidateHash, entry.codeHash)) {
      entry.attempts += 1;
      throw new AppError('invalid or expired reset code', 400);
    }
    if (!this.users.updatePassword) {
      throw new AppError('password reset is not supported', 501);
    }
    const passwordHash = await bcrypt.hash(newPassword, BCRYPT_COST);
    const ok = await this.users.updatePassword(entry.userId, passwordHash);
    this.resetCodes.delete(cleanEmail);
    if (!ok) throw new AppError('user not found', 404);
  }

  async loginWithGoogle(firebaseToken: string): Promise<{ user: AuthUser; token: string }> {
    if (!this.googleVerifier?.configured) {
      throw new AppError('firebase auth is not configured', 503);
    }
    const profile = await this.googleVerifier.verify(firebaseToken);
    return this.finishGoogleLogin(profile);
  }

  private async finishGoogleLogin(profile: GoogleUserProfile): Promise<{ user: AuthUser; token: string }> {
    const cleanEmail = normalizeEmail(profile.email);
    const existing = await this.users.findByEmail(cleanEmail);
    if (existing !== null) {
      if (existing.deletedAt !== null || !validRole(existing.role)) {
        throw new AppError('invalid credentials', 401);
      }
      return { user: asAuthUser(existing), token: this.tokens.generate(existing.id, existing.role) };
    }

    const cleanName = (profile.name.trim() || cleanEmail.split('@')[0] || 'Z FEST Member').slice(0, 150);
    const randomPassword = randomBytes(24).toString('hex');
    const passwordHash = await bcrypt.hash(randomPassword, BCRYPT_COST);
    const created = await this.users.create({
      name: cleanName,
      email: cleanEmail,
      passwordHash,
      role: 'customer',
    });
    return { user: asAuthUser(created), token: this.tokens.generate(created.id, created.role) };
  }
}

export { BCRYPT_COST, normalizeEmail };
