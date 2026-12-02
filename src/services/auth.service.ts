import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { AppError } from '../utils/app-error.js';
import type { AuthUser, StoredUser, UserRepository } from '../types/auth.types.js';

const { sign, verify } = jwt;

const BCRYPT_COST = 10;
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
  constructor(private readonly users: UserRepository, private readonly tokens: TokenService) {}
  get tokenService(): TokenService { return this.tokens; }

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
}

export { BCRYPT_COST, normalizeEmail };
