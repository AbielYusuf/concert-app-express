import type { RequestHandler } from 'express';
import { sendError } from '../utils/api-response.js';

export const notFoundHandler: RequestHandler = (_req, res) => {
  sendError(res, 'route not found', 404);
};
