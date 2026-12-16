import { AppError } from '../utils/app-error.js';
import type { ArticleRepository, ArticleStatus, ArticleWriteInput } from '../types/article.types.js';

const VALID_STATUSES = new Set<ArticleStatus>(['draft', 'published']);

export type RawArticleInput = {
  title: unknown;
  slug?: unknown;
  category?: unknown;
  excerpt?: unknown;
  content: unknown;
  coverImage?: unknown;
  authorName?: unknown;
  status?: unknown;
};

export function slugifyArticleTitle(input: string): string {
  return input
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 220);
}

function autoExcerpt(content: string): string {
  const plain = content
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^>\s+/gm, '')
    .replace(/^[-*]\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (plain.length <= 200) return plain;
  return `${plain.slice(0, 197).trimEnd()}...`;
}

export class ArticleService {
  constructor(
    private readonly repo: ArticleRepository,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private validateAndNormalize(
    input: RawArticleInput,
    existingPublishedAt: Date | null = null,
  ): ArticleWriteInput {
    if (typeof input.title !== 'string' || !input.title.trim() || [...input.title.trim()].length > 220) {
      throw new AppError('invalid article data', 400);
    }
    if (typeof input.content !== 'string' || !input.content.trim()) {
      throw new AppError('invalid article data', 400);
    }

    const title = input.title.trim();
    const content = input.content.trim();

    let slug: string;
    if (input.slug === undefined || input.slug === null || (typeof input.slug === 'string' && !input.slug.trim())) {
      slug = slugifyArticleTitle(title);
    } else if (typeof input.slug === 'string') {
      slug = slugifyArticleTitle(input.slug);
    } else {
      throw new AppError('invalid article data', 400);
    }
    if (!slug || slug.length > 240) {
      throw new AppError('invalid article slug', 400);
    }

    let category = 'News';
    if (input.category !== undefined && input.category !== null) {
      if (typeof input.category !== 'string') throw new AppError('invalid article data', 400);
      const trimmed = input.category.trim();
      if (trimmed.length > 80) throw new AppError('invalid article data', 400);
      if (trimmed) category = trimmed;
    }

    let excerpt: string | null = null;
    if (input.excerpt !== undefined && input.excerpt !== null) {
      if (typeof input.excerpt !== 'string') throw new AppError('invalid article data', 400);
      const trimmed = input.excerpt.trim();
      if ([...trimmed].length > 500) throw new AppError('invalid article data', 400);
      excerpt = trimmed || null;
    }
    if (excerpt === null) {
      excerpt = autoExcerpt(content);
    }

    let coverImage: string | null = null;
    if (input.coverImage !== undefined && input.coverImage !== null) {
      if (typeof input.coverImage !== 'string') throw new AppError('invalid article data', 400);
      const trimmed = input.coverImage.trim();
      if (trimmed) {
        if (
          [...trimmed].length > 500 ||
          (!/^https?:\/\//i.test(trimmed) && !trimmed.startsWith('/api/v1/media/'))
        ) {
          throw new AppError('invalid article cover image', 400);
        }
        coverImage = trimmed;
      }
    }

    let authorName = 'Z FEST Editorial';
    if (input.authorName !== undefined && input.authorName !== null) {
      if (typeof input.authorName !== 'string') throw new AppError('invalid article data', 400);
      const trimmed = input.authorName.trim();
      if ([...trimmed].length > 120) throw new AppError('invalid article data', 400);
      if (trimmed) authorName = trimmed;
    }

    let status: ArticleStatus = 'draft';
    if (input.status !== undefined && input.status !== null && input.status !== '') {
      if (typeof input.status !== 'string' || !VALID_STATUSES.has(input.status as ArticleStatus)) {
        throw new AppError('invalid article status', 400);
      }
      status = input.status as ArticleStatus;
    }

    const publishedAt = status === 'published' ? (existingPublishedAt ?? this.now()) : null;

    return {
      title,
      slug,
      category,
      excerpt,
      content,
      coverImage,
      authorName,
      status,
      publishedAt,
    };
  }

  async listPublic(q: string, category: string, page: number, per: number) {
    if (page < 1 || per < 1) throw new AppError('invalid pagination', 400);
    const actual = Math.min(per, 100);
    const result = await this.repo.listPublic(q.trim(), category.trim(), actual, (page - 1) * actual);
    return { ...result, page, per: actual };
  }

  async getBySlugPublic(slug: string) {
    const clean = slug.trim().toLowerCase();
    if (!clean) throw new AppError('article not found', 404);
    const article = await this.repo.getBySlugPublic(clean);
    if (article === null) throw new AppError('article not found', 404);
    return article;
  }

  async listAdmin(q: string, status: string, category: string, page: number, per: number) {
    if (page < 1 || per < 1) throw new AppError('invalid pagination', 400);
    if (status && !VALID_STATUSES.has(status as ArticleStatus)) {
      throw new AppError('invalid article status', 400);
    }
    const actual = Math.min(per, 100);
    const result = await this.repo.listAdmin(q.trim(), status, category.trim(), actual, (page - 1) * actual);
    return { ...result, page, per: actual };
  }

  async getAdmin(id: bigint) {
    const article = await this.repo.getById(id);
    if (article === null) throw new AppError('article not found', 404);
    return article;
  }

  async create(input: RawArticleInput) {
    const normalized = this.validateAndNormalize(input, null);
    const created = await this.repo.create(normalized);
    if (created === 'duplicate_slug') {
      throw new AppError('article slug already exists', 409);
    }
    return created;
  }

  async update(id: bigint, input: RawArticleInput) {
    const existing = await this.repo.getById(id);
    if (existing === null) throw new AppError('article not found', 404);
    const normalized = this.validateAndNormalize(input, existing.publishedAt);
    const updated = await this.repo.update(id, normalized);
    if (updated === 'missing') throw new AppError('article not found', 404);
    if (updated === 'duplicate_slug') throw new AppError('article slug already exists', 409);
    return updated;
  }

  async delete(id: bigint) {
    const res = await this.repo.delete(id);
    if (res === 'missing') throw new AppError('article not found', 404);
  }
}
