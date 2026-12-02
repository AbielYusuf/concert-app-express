import { AppError } from './app-error.js';

export function parsePagination(query: { page?: unknown; per_page?: unknown }): { page: number; perPage: number } {
  const page = query.page === undefined || query.page === '' ? 1 : parsePositiveInteger(query.page);
  const perPage = query.per_page === undefined || query.per_page === '' ? 20 : parsePositiveInteger(query.per_page);
  if (!Number.isSafeInteger((page - 1) * perPage)) throw new AppError('invalid pagination', 400);
  return { page, perPage };
}

function parsePositiveInteger(value: unknown): number {
  if (typeof value !== 'string' || !/^\d+$/.test(value)) throw new AppError('invalid pagination', 400);
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1) throw new AppError('invalid pagination', 400);
  return parsed;
}
