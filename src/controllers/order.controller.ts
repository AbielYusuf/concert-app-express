import type { RequestHandler, Response } from 'express';
import { parsePagination } from '../utils/pagination.js';
import type { AuthenticatedRequest } from '../middleware/auth.js';
import { sendSuccess } from '../utils/api-response.js';
import { AppError } from '../utils/app-error.js';
import { adminOrder, id, publicOrder } from '../types/order.types.js';
import type { OrderService } from '../services/order.service.js';

function userId(req: AuthenticatedRequest): bigint {
  if (req.auth === undefined) throw new AppError('authentication required', 401);
  return req.auth.userId;
}

function orderId(value: unknown): bigint {
  const parsed = id(String(value));
  if (parsed === null) throw new AppError('invalid order id', 400);
  return parsed;
}

export function orderControllers(service: OrderService) {
  const create: RequestHandler = async (req: AuthenticatedRequest, res: Response) => {
    sendSuccess(res, 'order created', publicOrder(await service.create(userId(req), req.body)), 201);
  };

  const list: RequestHandler = async (req: AuthenticatedRequest, res: Response) => {
    const { page, perPage } = parsePagination(req.query);
    const result = await service.list(userId(req), page, perPage);
    sendSuccess(res, 'orders retrieved', result.items.map(publicOrder), 200, { page: result.page, per_page: result.per, total: result.total });
  };

  const detail: RequestHandler = async (req: AuthenticatedRequest, res: Response) => {
    sendSuccess(res, 'order retrieved', publicOrder(await service.get(userId(req), orderId(req.params.id))));
  };

  const adminList: RequestHandler = async (req, res) => {
    const { page, perPage } = parsePagination(req.query);
    const rawEventId = req.query.event_id;
    const eventId = rawEventId === undefined || rawEventId === '' ? null : id(String(rawEventId));
    if (rawEventId !== undefined && rawEventId !== '' && eventId === null) throw new AppError('invalid event id', 400);
    const result = await service.adminList(String(req.query.status ?? ''), eventId, String(req.query.q ?? ''), page, perPage);
    sendSuccess(res, 'orders retrieved', result.items.map((order) => adminOrder(order)), 200, { page: result.page, per_page: result.per, total: result.total });
  };

  const adminDetail: RequestHandler = async (req, res) => {
    sendSuccess(res, 'order retrieved', adminOrder(await service.adminGet(orderId(req.params.id)), true));
  };

  return { create, list, detail, adminList, adminDetail };
}
