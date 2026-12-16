import type { RequestHandler } from 'express';
import { parsePagination } from '../utils/pagination.js';
import { sendSuccess } from '../utils/api-response.js';
import { AppError } from '../utils/app-error.js';
import { id } from '../types/master.types.js';
import { pubArticle } from '../types/article.types.js';
import type { ArticleService } from '../services/article.service.js';

function body(req: { body?: unknown }): Record<string, unknown> {
  if (typeof req.body !== 'object' || req.body === null || Array.isArray(req.body)) {
    throw new AppError('invalid article data', 400);
  }
  return req.body as Record<string, unknown>;
}

function pathId(value: unknown): bigint {
  const parsed = id(String(value));
  if (parsed === null) throw new AppError('invalid article id', 400);
  return parsed;
}

export function articleControllers(service: ArticleService) {
  const publicList: RequestHandler = async (req, res) => {
    const { page, perPage } = parsePagination(req.query);
    const result = await service.listPublic(
      String(req.query.q ?? ''),
      String(req.query.category ?? ''),
      page,
      perPage,
    );
    sendSuccess(res, 'articles retrieved', result.items.map(pubArticle), 200, {
      page: result.page,
      per_page: result.per,
      total: result.total,
    });
  };

  const publicDetail: RequestHandler = async (req, res) => {
    const article = await service.getBySlugPublic(String(req.params.slug ?? ''));
    sendSuccess(res, 'article retrieved', pubArticle(article));
  };

  const adminList: RequestHandler = async (req, res) => {
    const { page, perPage } = parsePagination(req.query);
    const result = await service.listAdmin(
      String(req.query.q ?? ''),
      String(req.query.status ?? ''),
      String(req.query.category ?? ''),
      page,
      perPage,
    );
    sendSuccess(res, 'articles retrieved', result.items.map(pubArticle), 200, {
      page: result.page,
      per_page: result.per,
      total: result.total,
    });
  };

  const adminDetail: RequestHandler = async (req, res) => {
    const article = await service.getAdmin(pathId(req.params.id));
    sendSuccess(res, 'article retrieved', pubArticle(article));
  };

  const extractPayload = (req: { body?: unknown }) => {
    const input = body(req);
    return {
      title: input.title,
      slug: input.slug,
      category: input.category,
      excerpt: input.excerpt,
      content: input.content,
      coverImage: input.cover_image,
      authorName: input.author_name,
      status: input.status,
    };
  };

  const adminCreate: RequestHandler = async (req, res) => {
    const created = await service.create(extractPayload(req));
    sendSuccess(res, 'article created', pubArticle(created), 201);
  };

  const adminUpdate: RequestHandler = async (req, res) => {
    const updated = await service.update(pathId(req.params.id), extractPayload(req));
    sendSuccess(res, 'article updated', pubArticle(updated));
  };

  const adminDelete: RequestHandler = async (req, res) => {
    await service.delete(pathId(req.params.id));
    sendSuccess(res, 'article deleted', undefined);
  };

  return { publicList, publicDetail, adminList, adminDetail, adminCreate, adminUpdate, adminDelete };
}
