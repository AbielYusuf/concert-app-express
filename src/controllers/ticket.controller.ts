import type { RequestHandler, Response } from 'express';
import { parsePagination } from '../utils/pagination.js';
import type { AuthenticatedRequest } from '../middleware/auth.js';
import { sendSuccess } from '../utils/api-response.js';
import { AppError } from '../utils/app-error.js';
import { id } from '../types/order.types.js';
import { publicTicket } from '../types/ticket.types.js';
import type { TicketService } from '../services/ticket.service.js';

function userId(req: AuthenticatedRequest): bigint {
  if (req.auth === undefined) throw new AppError('authentication required', 401);
  return req.auth.userId;
}

function ticketId(req: AuthenticatedRequest): bigint {
  const value = id(String(req.params.id));
  if (value === null) throw new AppError('invalid ticket id', 400);
  return value;
}

export function ticketControllers(service: TicketService) {
  const list: RequestHandler = async (req: AuthenticatedRequest, res: Response) => {
    const { page, perPage } = parsePagination(req.query);
    const result = await service.list(userId(req), page, perPage);
    sendSuccess(res, 'tickets retrieved', result.items.map(publicTicket), 200, { page: result.page, per_page: result.per, total: result.total });
  };

  const detail: RequestHandler = async (req: AuthenticatedRequest, res: Response) => {
    const ticket = await service.get(userId(req), ticketId(req));
    sendSuccess(res, 'ticket retrieved', publicTicket(ticket));
  };

  const qr: RequestHandler = async (req: AuthenticatedRequest, res: Response) => {
    const image = await service.qr(userId(req), ticketId(req));
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    res.status(200).end(image);
  };

  const adminValidate: RequestHandler = async (req: AuthenticatedRequest, res: Response) => {
    const body = req.body as { code?: unknown } | undefined;
    if (typeof body?.code !== 'string') {
      throw new AppError('ticket code is required', 400);
    }
    const result = await service.adminValidate(body.code);
    sendSuccess(
      res,
      result.outcome === 'checked_in'
        ? 'ticket checked in'
        : result.outcome === 'already_used'
          ? 'ticket already used'
          : 'ticket is cancelled',
      {
        outcome: result.outcome,
        ticket: publicTicket(result.ticket),
      },
    );
  };

  return { list, detail, qr, adminValidate };
}
