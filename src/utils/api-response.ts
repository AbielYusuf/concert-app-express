import type { Response } from 'express';
import type { ApiFailure, ApiSuccess, PaginationMeta } from '../types/api.js';

export function sendSuccess<T>(
  res: Response,
  message: string,
  data: T,
  statusCode = 200,
  meta?: PaginationMeta,
): void {
  const payload: ApiSuccess<T> = { success: true, message, data };
  if (meta !== undefined) {
    payload.meta = meta;
  }
  res.setHeader('Cache-Control', 'private, no-store');
  res.status(statusCode).json(payload);
}

export function sendError(res: Response, message: string, statusCode: number): void {
  const payload: ApiFailure = { success: false, message };
  res.setHeader('Cache-Control', 'private, no-store');
  res.status(statusCode).json(payload);
}
