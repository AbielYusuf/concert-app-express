import type { NextFunction, Request, Response } from 'express';
import { logger } from '../utils/logger.js';
import { isAppError } from '../utils/app-error.js';
import { sendError } from '../utils/api-response.js';

interface BodyParserError extends SyntaxError {
  status: number;
  body: unknown;
}

function isInvalidJsonError(error: unknown): error is BodyParserError {
  return error instanceof SyntaxError && typeof (error as Partial<BodyParserError>).status === 'number' && (error as Partial<BodyParserError>).status === 400 && 'body' in error;
}

function invalidJsonMessage(path: string): string {
  if (/^\/api\/v1\/admin\/payments\/\d+\/verify$/.test(path)) return 'invalid verification data';
  if (/^\/api\/v1\/orders\/\d+\/payment$/.test(path)) return 'invalid payment data';
  if (/^\/api\/v1\/auth\/(?:register|login)$/.test(path)) return 'invalid request';
  if (/^\/api\/v1\/admin\/artists(?:\/\d+)?$/.test(path)) return 'invalid artist data';
  if (/^\/api\/v1\/admin\/events\/\d+\/sales-status$/.test(path)) return 'invalid sales status';
  if (/^\/api\/v1\/admin\/events\/\d+\/artists$/.test(path)) return 'invalid artist ids';
  if (/^\/api\/v1\/admin\/events(?:\/\d+)?$/.test(path)) return 'invalid event data';
  if (/^\/api\/v1\/admin\/ticket-categories\/\d+$/.test(path) || /^\/api\/v1\/admin\/events\/\d+\/ticket-categories$/.test(path)) return 'invalid ticket category data';
  if (path === '/api/v1/orders') return 'invalid order data';
  return 'invalid JSON payload';
}

function context(req: Request, res: Response, error: unknown, statusCode: number) {
  return {
    request_id: res.locals.requestId,
    method: req.method,
    route: req.route?.path ?? req.path,
    status_code: statusCode,
    error,
  };
}

export function errorHandler(error: unknown, req: Request, res: Response, _next: NextFunction): void {
  if (res.headersSent) {
    logger.error('response_error_after_headers', context(req, res, error, res.statusCode));
    res.destroy();
    return;
  }

  if (typeof error === 'object' && error !== null && 'status' in error && error.status === 413) {
    sendError(res, 'request body too large', 413);
    return;
  }

  if (isInvalidJsonError(error)) {
    sendError(res, invalidJsonMessage(req.path), 400);
    return;
  }

  if (isAppError(error)) {
    if (!error.expose) logger.error('request_failed', context(req, res, error, 500));
    sendError(res, error.expose ? error.message : 'internal server error', error.expose ? error.statusCode : 500);
    return;
  }

  logger.error('unhandled_request_error', context(req, res, error, 500));
  sendError(res, 'internal server error', 500);
}
