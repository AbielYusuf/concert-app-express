import type { RequestHandler, Response } from 'express';
import type { AuthenticatedRequest } from '../middleware/auth.js';
import { sendSuccess } from '../utils/api-response.js';
import { AppError } from '../utils/app-error.js';
import { id, pubEventList } from '../types/master.types.js';
import type { FavoriteService } from '../services/favorite.service.js';

function getUserId(req: AuthenticatedRequest): bigint {
  if (req.auth === undefined) throw new AppError('authentication required', 401);
  return req.auth.userId;
}

function getEventId(req: AuthenticatedRequest): bigint {
  const parsed = id(String(req.params.eventId));
  if (parsed === null) throw new AppError('invalid event id', 400);
  return parsed;
}

export function favoriteControllers(service: FavoriteService) {
  const list: RequestHandler = async (req: AuthenticatedRequest, res: Response) => {
    const events = await service.list(getUserId(req));
    const serialized = events.map(pubEventList);
    sendSuccess(res, 'favorites retrieved', {
      event_ids: serialized.map((e) => e.id),
      events: serialized,
    });
  };

  const add: RequestHandler = async (req: AuthenticatedRequest, res: Response) => {
    const result = await service.add(getUserId(req), getEventId(req));
    sendSuccess(res, 'event added to favorites', {
      event_id: Number(result.eventId),
      favorited: result.favorited,
    });
  };

  const remove: RequestHandler = async (req: AuthenticatedRequest, res: Response) => {
    const result = await service.remove(getUserId(req), getEventId(req));
    sendSuccess(res, 'event removed from favorites', {
      event_id: Number(result.eventId),
      favorited: result.favorited,
    });
  };

  return { list, add, remove };
}
