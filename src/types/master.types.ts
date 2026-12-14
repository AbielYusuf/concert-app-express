export type Role = 'customer' | 'admin';
export type EventStatus = 'draft' | 'published' | 'cancelled' | 'completed';
export type SalesStatus = 'not_started' | 'open' | 'closed';
export type Artist = {
  id: bigint;
  name: string;
  description: string | null;
  photo: string | null;
  genre?: string | null;
  origin?: string | null;
  instagramUrl?: string | null;
  spotifyUrl?: string | null;
  createdAt: Date;
  updatedAt: Date;
  events?: EventSummary[];
};
export type ArtistWriteInput = {
  name: string;
  description: string | null;
  photo: string | null;
  genre?: string | null;
  origin?: string | null;
  instagramUrl?: string | null;
  spotifyUrl?: string | null;
};
export type EventSummary = { id: bigint; title: string; eventDate: Date; location: string; status: EventStatus };
export type Category = { id: bigint; eventId: bigint; name: string; price: string; quota: number; createdAt: Date; updatedAt: Date };
export type EventRecord = { id: bigint; title: string; description: string; location: string; eventDate: Date; startTime: Date | null; image: string | null; status: EventStatus; salesStatus: SalesStatus; artists: Artist[]; ticketCategories: Category[]; createdAt: Date; updatedAt: Date };
export type CategoryAvailability = { categoryId: bigint; name: string; quota: number; sold: number; reserved: number; available: number };
export type CategoryOccupiedSeats = { categoryId: bigint; occupiedSeats: string[] };
export interface ArtistRepository { list(q:string,limit:number,offset:number):Promise<{items:Artist[];total:number}>; get(id:bigint):Promise<Artist|null>; create(v:ArtistWriteInput):Promise<Artist>; update(id:bigint,v:ArtistWriteInput):Promise<Artist|null>; delete(id:bigint):Promise<'ok'|'missing'|'conflict'> }
export interface EventRepository { list(q:string,status:string,page:number,per:number):Promise<{items:EventRecord[];total:number}>; adminList?(q:string,status:string,page:number,per:number):Promise<{items:EventRecord[];total:number}>; get(id:bigint):Promise<EventRecord|null>; create(v:Omit<EventRecord,'id'|'artists'|'ticketCategories'|'createdAt'|'updatedAt'>):Promise<EventRecord>; update(id:bigint,v:Omit<EventRecord,'id'|'artists'|'ticketCategories'|'createdAt'|'updatedAt'>):Promise<EventRecord|null>; delete(id:bigint):Promise<'ok'|'missing'|'conflict'>; salesStatus(id:bigint,status:SalesStatus):Promise<EventRecord|null>; replaceArtists(id:bigint,artistIds:bigint[]):Promise<'missing'|'artist_missing'|EventRecord> }
export interface CategoryRepository { list(eventId:bigint,limit:number,offset:number):Promise<{items:Category[];total:number}|null>; get(id:bigint):Promise<Category|null>; create(v:Pick<Category,'eventId'|'name'|'price'|'quota'>):Promise<'event_missing'|'duplicate'|Category>; update(id:bigint,v:Pick<Category,'name'|'price'|'quota'>):Promise<'missing'|'duplicate'|Category>; delete(id:bigint):Promise<'missing'|'conflict'|'ok'>; availability(eventId:bigint,now:Date):Promise<CategoryAvailability[]|'event_missing'>; occupiedSeats?(eventId:bigint,now:Date):Promise<CategoryOccupiedSeats[]|'event_missing'> }

export const id = (s:string):bigint|null => /^\d+$/.test(s) && BigInt(s)>0n && BigInt(s)<=18_446_744_073_709_551_615n ? BigInt(s) : null;

function decimalString(value: string): string {
  return value.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
}

function eventSummary(e: EventSummary) {
  return { id: Number(e.id), title: e.title, event_date: e.eventDate, location: e.location, status: e.status };
}

export const pubArtist = (a:Artist) => ({
  id: Number(a.id),
  name: a.name,
  description: a.description,
  photo: a.photo,
  genre: a.genre ?? null,
  origin: a.origin ?? null,
  instagram_url: a.instagramUrl ?? null,
  spotify_url: a.spotifyUrl ?? null,
  events: (a.events ?? []).map(eventSummary),
  created_at: a.createdAt,
  updated_at: a.updatedAt,
});
export const pubCategory = (c:Category) => ({id:Number(c.id),event_id:Number(c.eventId),name:c.name,price:decimalString(c.price),quota:c.quota});

function rawArtist(a: Artist) {
  return {
    id: Number(a.id),
    name: a.name,
    ...(a.description === null ? {} : { description: a.description }),
    ...(a.photo === null ? {} : { photo: a.photo }),
    ...(a.genre == null ? {} : { genre: a.genre }),
    ...(a.origin == null ? {} : { origin: a.origin }),
    ...(a.instagramUrl == null ? {} : { instagram_url: a.instagramUrl }),
    ...(a.spotifyUrl == null ? {} : { spotify_url: a.spotifyUrl }),
    created_at: a.createdAt,
    updated_at: a.updatedAt,
  };
}

function rawCategory(c: Category) {
  return { id: Number(c.id), event_id: Number(c.eventId), name: c.name, price: decimalString(c.price), quota: c.quota, created_at: c.createdAt, updated_at: c.updatedAt };
}

export function pubEventList(e: EventRecord) {
  return {
    id: Number(e.id),
    title: e.title,
    description: e.description,
    location: e.location,
    event_date: e.eventDate,
    ...(e.startTime === null ? {} : { start_time: e.startTime }),
    ...(e.image === null ? {} : { image: e.image }),
    status: e.status,
    sales_status: e.salesStatus,
    ...(e.artists.length === 0 ? {} : { artists: e.artists.map(rawArtist) }),
    ...(e.ticketCategories.length === 0 ? {} : { ticket_categories: e.ticketCategories.map(rawCategory) }),
    created_at: e.createdAt,
    updated_at: e.updatedAt,
  };
}

export function pubEvent(e: EventRecord, newRecord = false) {
  return {
    id: Number(e.id),
    title: e.title,
    description: e.description,
    location: e.location,
    event_date: e.eventDate,
    start_time: e.startTime,
    image: e.image,
    status: e.status,
    sales_status: e.salesStatus,
    artists: newRecord ? null : e.artists.map(rawArtist),
    ticket_categories: newRecord ? null : e.ticketCategories.map(rawCategory),
  };
}

export const pubAvailability = (a: CategoryAvailability) => ({ category_id: Number(a.categoryId), name: a.name, quota: a.quota, sold: a.sold, reserved: a.reserved, available: a.available });
export const pubOccupiedSeats = (s: CategoryOccupiedSeats) => ({ ticket_category_id: Number(s.categoryId), occupied_seats: s.occupiedSeats });
