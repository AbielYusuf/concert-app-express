import type { RequestHandler } from 'express';
import { sendError } from '../utils/api-response.js';

export type RateLimitBucket = 'auth' | 'upload' | 'order' | 'public' | 'general';

export interface RateLimitConfig {
  enabled: boolean;
  windowSeconds: number;
  limits: Record<RateLimitBucket, number>;
}

interface Counter {
  count: number;
  resetAt: number;
}

export function rateLimitBucket(method: string, path: string): RateLimitBucket | null {
  const normalizedPath = path.toLowerCase().replace(/\/+$/, '') || '/';
  if (normalizedPath === '/api/v1/health') return null;
  if (method === 'POST' && /^\/api\/v1\/auth\/(?:login|register|forgot-password|reset-password)$/.test(normalizedPath)) return 'auth';
  if (method === 'POST' && (/^\/api\/v1\/orders\/\d+\/payment\/proof$/.test(normalizedPath) || normalizedPath === '/api/v1/admin/uploads')) return 'upload';
  if (method === 'POST' && (normalizedPath === '/api/v1/orders' || /^\/api\/v1\/admin\/payments\/\d+\/verify$/.test(normalizedPath))) return 'order';
  if (method === 'GET' && (normalizedPath === '/api/v1/events' || normalizedPath === '/api/v1/artists' || normalizedPath === '/api/v1/articles' || /^\/api\/v1\/(?:events|artists)\/\d+$/.test(normalizedPath) || /^\/api\/v1\/events\/\d+\/ticket-categories$/.test(normalizedPath) || /^\/api\/v1\/(?:media|articles)\/[^/]+$/.test(normalizedPath))) return 'public';
  return 'general';
}

export function createRateLimitMiddleware(config: RateLimitConfig): RequestHandler {
  const counters = new Map<string, Counter>();
  const windowMs = config.windowSeconds * 1000;
  return (req, res, next) => {
    if (!config.enabled) {
      next();
      return;
    }
    const bucket = rateLimitBucket(req.method, req.path);
    if (bucket === null) {
      next();
      return;
    }
    const now = Date.now();
    for (const [key, counter] of counters) {
      if (counter.resetAt <= now) counters.delete(key);
    }
    const key = `${bucket}:${req.ip ?? 'unknown'}`;
    const current = counters.get(key);
    if (current !== undefined && current.count >= config.limits[bucket]) {
      const retryAfter = Math.max(1, Math.ceil((current.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfter));
      sendError(res, 'rate limit exceeded', 429);
      return;
    }
    if (current === undefined) counters.set(key, { count: 1, resetAt: now + windowMs });
    else current.count += 1;
    next();
  };
}
