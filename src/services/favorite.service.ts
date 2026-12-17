import { AppError } from '../utils/app-error.js';
import type { FavoriteRepository } from '../repositories/favorite.repository.js';
import type { EventRecord } from '../types/master.types.js';

export class FavoriteService {
  constructor(private readonly repository: FavoriteRepository) {}

  async list(userId: bigint): Promise<EventRecord[]> {
    return this.repository.listByUser(userId);
  }

  async add(userId: bigint, eventId: bigint): Promise<{ eventId: bigint; favorited: true }> {
    if (eventId <= 0n) throw new AppError('invalid event id', 400);
    const result = await this.repository.add(userId, eventId);
    if (result === 'event_missing') throw new AppError('event not found', 404);
    return { eventId, favorited: true };
  }

  async remove(userId: bigint, eventId: bigint): Promise<{ eventId: bigint; favorited: false }> {
    if (eventId <= 0n) throw new AppError('invalid event id', 400);
    await this.repository.remove(userId, eventId);
    return { eventId, favorited: false };
  }
}
