import type { RequestHandler } from 'express';
import { parsePagination } from '../utils/pagination.js';
import { sendSuccess } from '../utils/api-response.js';
import { AppError } from '../utils/app-error.js';
import { id, pubArtist, pubAvailability, pubCategory, pubEvent, pubEventList, pubOccupiedSeats, type SalesStatus } from '../types/master.types.js';
import type { MasterService } from '../services/master.service.js';

function body(req: { body?: unknown }, message: string): Record<string, unknown> {
  if (typeof req.body !== 'object' || req.body === null || Array.isArray(req.body)) throw new AppError(message, 400);
  return req.body as Record<string, unknown>;
}

function pathId(value: unknown, message: string): bigint {
  const parsed = id(String(value));
  if (parsed === null) throw new AppError(message, 400);
  return parsed;
}

function date(value: unknown, optional = false): Date | null {
  if (value === undefined || value === null) return optional ? null : new Date(NaN);
  if (typeof value !== 'string') return new Date(NaN);
  const match = /^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(value);
  if (match === null) return new Date(NaN);
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (month < 1 || month > 12 || day < 1 || day > (days[month - 1] ?? 0)) return new Date(NaN);
  return new Date(value);
}

function price(value: unknown): string {
  if (value === undefined || value === null) return '0';
  return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
}

function quota(value: unknown): number {
  if (value === undefined || value === null) return 0;
  return typeof value === 'number' ? value : Number.NaN;
}

export function masterControllers(service: MasterService) {
  const artistList: RequestHandler = async (req, res) => {
    const { page, perPage } = parsePagination(req.query);
    const result = await service.artistList(String(req.query.q ?? ''), page, perPage);
    sendSuccess(res, 'artists retrieved', result.items.map(pubArtist), 200, { page: result.page, per_page: result.per, total: result.total });
  };

  const artistDetail: RequestHandler = async (req, res) => {
    sendSuccess(res, 'artist retrieved', pubArtist(await service.artistGet(pathId(req.params.id, 'invalid artist id'))));
  };

  const artistCreate: RequestHandler = async (req, res) => {
    const input = body(req, 'invalid artist data');
    const artist = await service.artistCreate({
      name: input.name as string,
      description: (input.description ?? null) as string | null,
      photo: (input.photo ?? null) as string | null,
      genre: (input.genre ?? null) as string | null,
      origin: (input.origin ?? null) as string | null,
      instagramUrl: (input.instagram_url ?? null) as string | null,
      spotifyUrl: (input.spotify_url ?? null) as string | null,
    });
    sendSuccess(res, 'artist created', pubArtist(artist), 201);
  };

  const artistUpdate: RequestHandler = async (req, res) => {
    const artistId = pathId(req.params.id, 'invalid artist id');
    const input = body(req, 'invalid artist data');
    const artist = await service.artistUpdate(artistId, {
      name: input.name as string,
      description: (input.description ?? null) as string | null,
      photo: (input.photo ?? null) as string | null,
      genre: (input.genre ?? null) as string | null,
      origin: (input.origin ?? null) as string | null,
      instagramUrl: (input.instagram_url ?? null) as string | null,
      spotifyUrl: (input.spotify_url ?? null) as string | null,
    });
    sendSuccess(res, 'artist updated', pubArtist(artist));
  };

  const artistDelete: RequestHandler = async (req, res) => {
    await service.artistDelete(pathId(req.params.id, 'invalid artist id'));
    sendSuccess(res, 'artist deleted', undefined);
  };

  const eventList: RequestHandler = async (req, res) => {
    const { page, perPage } = parsePagination(req.query);
    const result = await service.eventList(String(req.query.q ?? ''), String(req.query.status ?? ''), page, perPage);
    sendSuccess(res, 'events retrieved', result.items.map(pubEventList), 200, { page: result.page, per_page: result.per, total: result.total });
  };

  const adminEventList: RequestHandler = async (req, res) => {
    const { page, perPage } = parsePagination(req.query);
    const result = await service.adminEventList(String(req.query.q ?? ''), String(req.query.status ?? ''), page, perPage);
    sendSuccess(res, 'events retrieved', result.items.map(pubEventList), 200, { page: result.page, per_page: result.per, total: result.total });
  };

  const eventDetail: RequestHandler = async (req, res) => {
    sendSuccess(res, 'event retrieved', pubEvent(await service.eventGet(pathId(req.params.id, 'invalid event id'))));
  };

  const eventData = (req: { body?: unknown }) => {
    const input = body(req, 'invalid event data');
    return {
      title: input.title as string,
      description: input.description as string,
      location: input.location as string,
      eventDate: date(input.event_date) as Date,
      startTime: date(input.start_time, true),
      image: (input.image ?? null) as string | null,
      status: (input.status ?? '') as EventStatusInput,
      salesStatus: (input.sales_status ?? '') as SalesStatusInput,
    };
  };

  const eventCreate: RequestHandler = async (req, res) => {
    sendSuccess(res, 'event created', pubEvent(await service.eventCreate(eventData(req)), true), 201);
  };

  const eventUpdate: RequestHandler = async (req, res) => {
    const eventId = pathId(req.params.id, 'invalid event id');
    sendSuccess(res, 'event updated', pubEvent(await service.eventUpdate(eventId, eventData(req))));
  };

  const eventDelete: RequestHandler = async (req, res) => {
    await service.eventDelete(pathId(req.params.id, 'invalid event id'));
    sendSuccess(res, 'event deleted', undefined);
  };

  const sales: RequestHandler = async (req, res) => {
    const eventId = pathId(req.params.id, 'invalid event id');
    const input = body(req, 'invalid sales status');
    sendSuccess(res, 'sales status updated', pubEvent(await service.eventSales(eventId, input.sales_status as SalesStatus)));
  };

  const artists: RequestHandler = async (req, res) => {
    const eventId = pathId(req.params.id, 'invalid event id');
    const input = body(req, 'invalid artist ids');
    if (!Array.isArray(input.artist_ids)) throw new AppError('invalid artist ids', 400);
    const artistIds = input.artist_ids.map((value) => {
      if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) throw new AppError('invalid artist ids', 400);
      return BigInt(value);
    });
    sendSuccess(res, 'event artists updated', pubEvent(await service.replaceArtists(eventId, artistIds)));
  };

  const cats: RequestHandler = async (req, res) => {
    const eventId = pathId(req.params.id, 'invalid event id');
    const { page, perPage } = parsePagination(req.query);
    const result = await service.categoryList(eventId, page, perPage);
    sendSuccess(res, 'ticket categories retrieved', result.items.map(pubCategory), 200, { page: result.page, per_page: result.per, total: result.total });
  };

  const availability: RequestHandler = async (req, res) => {
    const result = await service.availability(pathId(req.params.id, 'invalid event id'));
    sendSuccess(res, 'availability retrieved', result.map(pubAvailability));
  };

  const occupiedSeats: RequestHandler = async (req, res) => {
    const result = await service.occupiedSeats(pathId(req.params.id, 'invalid event id'));
    sendSuccess(res, 'occupied seats retrieved', result.map(pubOccupiedSeats));
  };

  const catCreate: RequestHandler = async (req, res) => {
    const eventId = pathId(req.params.id, 'invalid event id');
    const input = body(req, 'invalid ticket category data');
    const category = await service.categoryCreate({ eventId, name: input.name as string, price: price(input.price), quota: quota(input.quota) });
    sendSuccess(res, 'ticket category created', pubCategory(category), 201);
  };

  const catUpdate: RequestHandler = async (req, res) => {
    const categoryId = pathId(req.params.categoryId, 'invalid category id');
    const input = body(req, 'invalid ticket category data');
    const category = await service.categoryUpdate(categoryId, { name: input.name as string, price: price(input.price), quota: quota(input.quota) });
    sendSuccess(res, 'ticket category updated', pubCategory(category));
  };

  const catDelete: RequestHandler = async (req, res) => {
    await service.categoryDelete(pathId(req.params.categoryId, 'invalid category id'));
    sendSuccess(res, 'ticket category deleted', undefined);
  };

  return { artistList, artistDetail, artistCreate, artistUpdate, artistDelete, eventList, adminEventList, eventDetail, eventCreate, eventUpdate, eventDelete, sales, artists, cats, availability, occupiedSeats, catCreate, catUpdate, catDelete };
}

type EventStatusInput = 'draft' | 'published' | 'cancelled' | 'completed' | '';
type SalesStatusInput = 'not_started' | 'open' | 'closed' | '';
