import { randomUUID } from 'node:crypto';
import type { RequestHandler } from 'express';
import { logger, type Logger } from '../utils/logger.js';

const requestIdPattern = /^[A-Za-z0-9_-]{8,64}$/;

export function createRequestContext(log: Logger = logger): RequestHandler {
  return (req, res, next) => {
    const incoming = req.get('X-Request-ID');
    const requestId = incoming !== undefined && requestIdPattern.test(incoming) ? incoming : randomUUID();
    res.locals.requestId = requestId;
    res.setHeader('X-Request-ID', requestId);
    const started = process.hrtime.bigint();
    let completed = false;
    res.on('finish', () => {
      completed = true;
      log.info('http_request', {
        request_id: requestId,
        method: req.method,
        route: req.route?.path ?? req.path,
        status_code: res.statusCode,
        duration_ms: Number(process.hrtime.bigint() - started) / 1_000_000,
      });
    });
    res.on('close', () => {
      if (!completed) log.warn('http_request_aborted', { request_id: requestId, method: req.method, route: req.route?.path ?? req.path });
    });
    next();
  };
}
