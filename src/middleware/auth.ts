import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { AppError } from '../utils/app-error.js';
import type { TokenService, Role } from '../services/auth.service.js';

export interface AuthenticatedRequest extends Request { auth?: { userId: bigint; role: Role } }

export function authenticate(tokens: TokenService): RequestHandler {
  return (req: AuthenticatedRequest, _res: Response, next: NextFunction) => {
    const parts = (req.get('authorization') ?? '').trim().split(/\s+/);
    if (parts.length !== 2 || parts[0]?.toLowerCase() !== 'bearer') return next(new AppError('authentication required', 401));
    try {
      const claims = tokens.parse(parts[1] ?? '');
      req.auth = { userId: BigInt(claims.user_id), role: claims.role };
      next();
    } catch { next(new AppError('authentication required', 401)); }
  };
}

export function requireRole(...roles: Role[]): RequestHandler {
  return (req: AuthenticatedRequest, _res, next) => {
    if (req.auth === undefined) return next(new AppError('authentication required', 401));
    if (!roles.includes(req.auth.role)) return next(new AppError('forbidden', 403));
    next();
  };
}
