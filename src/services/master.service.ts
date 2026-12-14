import { AppError } from '../utils/app-error.js';
import type { ArtistRepository, CategoryAvailability, CategoryRepository, EventRecord, EventRepository, EventStatus, SalesStatus } from '../types/master.types.js';

const statuses = new Set(['draft', 'published', 'cancelled', 'completed']);
const sales = new Set(['not_started', 'open', 'closed']);
const zeroEventTime = new Date('0001-01-01T00:00:00.000Z').getTime();

type EventInput = Omit<EventRecord, 'id' | 'artists' | 'ticketCategories' | 'createdAt' | 'updatedAt' | 'status' | 'salesStatus'> & { status: EventStatus | ''; salesStatus: SalesStatus | '' };
type NormalizedEventInput = Omit<EventRecord, 'id' | 'artists' | 'ticketCategories' | 'createdAt' | 'updatedAt'>;
type ArtistInput = {
  name: string;
  description: string | null;
  photo: string | null;
  genre?: string | null;
  origin?: string | null;
  instagramUrl?: string | null;
  spotifyUrl?: string | null;
};
type CategoryInput = { name: string; price: string; quota: number };

function normalizeCategoryPrice(value: string): string | null {
  const match = /^([+-]?)(?:(\d+)(?:\.(\d*))?|\.(\d+))(?:[eE]([+-]?\d+))?$/.exec(value);
  if (match === null) return null;
  const fraction = match[3] ?? match[4] ?? '';
  const text = `${match[2] ?? '0'}${fraction}`.replace(/^0+(?=\d)/, '');
  if (text === '0') return '0';
  if (match[1] === '-') return null;
  const exponent = Number(match[5] ?? 0);
  const scale = fraction.length - exponent;
  if (!Number.isSafeInteger(exponent) || Math.abs(exponent) > 1000 || text.length > 1000 || scale > 1000) return null;
  const digits = BigInt(text);
  let cents: bigint;
  if (scale <= 2) {
    cents = digits * 10n ** BigInt(2 - scale);
  } else {
    const divisor = 10n ** BigInt(scale - 2);
    if (digits % divisor !== 0n) return null;
    cents = digits / divisor;
  }
  if (cents > 999999999999n) return null;
  return `${cents / 100n}.${(cents % 100n).toString().padStart(2, '0')}`;
}

export class MasterService {
  constructor(
    readonly artists: ArtistRepository,
    readonly events: EventRepository,
    readonly categories: CategoryRepository,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async artistList(q: string, page: number, per: number) {
    if (page < 1 || per < 1) throw new AppError('invalid pagination', 400);
    const actual = Math.min(per, 100);
    const result = await this.artists.list(q.trim(), actual, (page - 1) * actual);
    return { ...result, page, per: actual };
  }

  async artistGet(id: bigint) {
    const item = await this.artists.get(id);
    if (item === null) throw new AppError('artist not found', 404);
    return item;
  }

  private validateOptionalHttpUrl(value: string | null | undefined, maxLength: number): string | null {
    if (value === undefined || value === null) return null;
    if (typeof value !== 'string') throw new AppError('invalid artist data', 400);
    const trimmed = value.trim();
    if (!trimmed) return null;
    if ([...trimmed].length > maxLength || !/^https?:\/\//i.test(trimmed)) {
      throw new AppError('invalid artist data', 400);
    }
    return trimmed;
  }

  private validateArtist(value: ArtistInput): ArtistInput {
    if (typeof value.name !== 'string' || !value.name.trim() || [...value.name].length > 150 ||
      (value.description !== null && typeof value.description !== 'string') ||
      (value.photo !== null && typeof value.photo !== 'string') ||
      (value.genre !== undefined && value.genre !== null && typeof value.genre !== 'string') ||
      (value.origin !== undefined && value.origin !== null && typeof value.origin !== 'string') ||
      (value.description !== null && [...value.description].length > 65535) ||
      (value.photo !== null && [...value.photo].length > 500) ||
      (typeof value.genre === 'string' && [...value.genre.trim()].length > 100) ||
      (typeof value.origin === 'string' && [...value.origin.trim()].length > 120)) {
      throw new AppError('invalid artist data', 400);
    }
    const genre = typeof value.genre === 'string' && value.genre.trim() ? value.genre.trim() : null;
    const origin = typeof value.origin === 'string' && value.origin.trim() ? value.origin.trim() : null;
    const instagramUrl = this.validateOptionalHttpUrl(value.instagramUrl, 500);
    const spotifyUrl = this.validateOptionalHttpUrl(value.spotifyUrl, 500);
    return {
      ...value,
      name: value.name.trim(),
      genre,
      origin,
      instagramUrl,
      spotifyUrl,
    };
  }

  async artistCreate(value: ArtistInput) {
    return this.artists.create(this.validateArtist(value));
  }

  async artistUpdate(id: bigint, value: ArtistInput) {
    const input = this.validateArtist(value);
    const item = await this.artists.update(id, input);
    if (item === null) throw new AppError('artist not found', 404);
    return item;
  }

  async artistDelete(id: bigint) {
    const result = await this.artists.delete(id);
    if (result === 'missing') throw new AppError('artist not found', 404);
    if (result === 'conflict') throw new AppError('artist is associated with events and cannot be deleted', 409);
  }

  private validateEvent(value: EventInput) {
    if (typeof value.title !== 'string' || !value.title.trim() || [...value.title].length > 255 ||
      typeof value.description !== 'string' || !value.description.trim() ||
      typeof value.location !== 'string' || !value.location.trim() || [...value.location].length > 255 ||
      !(value.eventDate instanceof Date) || Number.isNaN(value.eventDate.valueOf()) || value.eventDate.valueOf() === zeroEventTime ||
      (value.startTime !== null && (!(value.startTime instanceof Date) || Number.isNaN(value.startTime.valueOf()))) ||
      (value.image !== null && typeof value.image !== 'string') ||
      (value.image !== null && [...value.image].length > 500)) {
      throw new AppError('invalid event data', 400);
    }
    if (value.status !== '' && !statuses.has(value.status)) throw new AppError('invalid event status', 400);
    if (value.salesStatus !== '' && !sales.has(value.salesStatus)) throw new AppError('invalid sales status', 400);
  }

  private normalizeEvent(value: EventInput): NormalizedEventInput {
    return {
      ...value,
      title: value.title.trim(),
      location: value.location.trim(),
      status: value.status || 'draft',
      salesStatus: value.salesStatus || 'not_started',
    };
  }

  async eventList(q: string, status: string, page: number, per: number) {
    if (page < 1 || per < 1) throw new AppError('invalid pagination', 400);
    if (status && !['published', 'completed'].includes(status)) throw new AppError('invalid status filter', 400);
    const result = await this.events.list(q.trim(), status, page, Math.min(per, 100));
    return { ...result, page, per };
  }

  async adminEventList(q: string, status: string, page: number, per: number) {
    if (page < 1 || per < 1) throw new AppError('invalid pagination', 400);
    if (status && !statuses.has(status)) throw new AppError('invalid status filter', 400);
    const actualPer = Math.min(per, 100);
    const result = this.events.adminList
      ? await this.events.adminList(q.trim(), status, page, actualPer)
      : await this.events.list(q.trim(), status, page, actualPer);
    return { ...result, page, per: actualPer };
  }

  async eventGet(id: bigint) {
    const item = await this.events.get(id);
    if (item === null || !['published', 'completed'].includes(item.status)) throw new AppError('event not found', 404);
    return item;
  }

  async eventCreate(value: EventInput) {
    this.validateEvent(value);
    return this.events.create(this.normalizeEvent(value));
  }

  async eventUpdate(id: bigint, value: EventInput) {
    this.validateEvent(value);
    const item = await this.events.update(id, this.normalizeEvent(value));
    if (item === null) throw new AppError('event not found', 404);
    return item;
  }

  async eventDelete(id: bigint) {
    const result = await this.events.delete(id);
    if (result === 'missing') throw new AppError('event not found', 404);
    if (result === 'conflict') throw new AppError('event has transactional records and cannot be deleted', 409);
  }

  async eventSales(id: bigint, status: SalesStatus) {
    if (!sales.has(status)) throw new AppError('invalid sales status', 400);
    const item = await this.events.salesStatus(id, status);
    if (item === null) throw new AppError('event not found', 404);
    return item;
  }

  async replaceArtists(eventId: bigint, artistIds: bigint[]) {
    if (artistIds.some((id) => id === 0n) || new Set(artistIds).size !== artistIds.length) throw new AppError('invalid artist ids', 400);
    const result = await this.events.replaceArtists(eventId, artistIds);
    if (result === 'missing') throw new AppError('event not found', 404);
    if (result === 'artist_missing') throw new AppError('artist not found', 404);
    return result;
  }

  async categoryList(eventId: bigint, page: number, per: number) {
    if (page < 1 || per < 1) throw new AppError('invalid pagination', 400);
    const actual = Math.min(per, 100);
    const result = await this.categories.list(eventId, actual, (page - 1) * actual);
    if (result === null) throw new AppError('event not found', 404);
    return { ...result, page, per: actual };
  }

  private validateCategory(value: CategoryInput): CategoryInput {
    const normalizedPrice = typeof value.price === 'string' ? normalizeCategoryPrice(value.price) : null;
    if (typeof value.name !== 'string' || !value.name.trim() || [...value.name].length > 100 ||
      normalizedPrice === null || !Number.isSafeInteger(value.quota) || value.quota < 0 || value.quota > 4_294_967_295) {
      throw new AppError('invalid ticket category data', 400);
    }
    return { ...value, name: value.name.trim(), price: normalizedPrice };
  }

  async categoryCreate(value: CategoryInput & { eventId: bigint }) {
    const input = this.validateCategory(value);
    const result = await this.categories.create({ ...input, eventId: value.eventId });
    if (result === 'event_missing') throw new AppError('event not found', 404);
    if (result === 'duplicate') throw new AppError('ticket category name already exists for event', 409);
    return result;
  }

  async categoryUpdate(id: bigint, value: CategoryInput) {
    const input = this.validateCategory(value);
    const result = await this.categories.update(id, input);
    if (result === 'missing') throw new AppError('ticket category not found', 404);
    if (result === 'duplicate') throw new AppError('ticket category name already exists for event', 409);
    return result;
  }

  async categoryDelete(id: bigint) {
    const result = await this.categories.delete(id);
    if (result === 'missing') throw new AppError('ticket category not found', 404);
    if (result === 'conflict') throw new AppError('ticket category has transaction references', 409);
  }

  async availability(eventId: bigint): Promise<CategoryAvailability[]> {
    const result = await this.categories.availability(eventId, this.now());
    if (result === 'event_missing') throw new AppError('event not found', 404);
    return result;
  }

  async occupiedSeats(eventId: bigint) {
    if (this.categories.occupiedSeats === undefined) return [];
    const result = await this.categories.occupiedSeats(eventId, this.now());
    if (result === 'event_missing') throw new AppError('event not found', 404);
    return result;
  }
}
