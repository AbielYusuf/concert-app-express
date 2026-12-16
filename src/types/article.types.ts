export type ArticleStatus = 'draft' | 'published';

export type Article = {
  id: bigint;
  title: string;
  slug: string;
  category: string;
  excerpt: string | null;
  content: string;
  coverImage: string | null;
  authorName: string;
  status: ArticleStatus;
  publishedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

export type ArticleWriteInput = {
  title: string;
  slug: string;
  category: string;
  excerpt: string | null;
  content: string;
  coverImage: string | null;
  authorName: string;
  status: ArticleStatus;
  publishedAt: Date | null;
};

export interface ArticleRepository {
  listPublic(q: string, category: string, limit: number, offset: number): Promise<{ items: Article[]; total: number }>;
  getBySlugPublic(slug: string): Promise<Article | null>;
  listAdmin(q: string, status: string, category: string, limit: number, offset: number): Promise<{ items: Article[]; total: number }>;
  getById(id: bigint): Promise<Article | null>;
  create(value: ArticleWriteInput): Promise<'duplicate_slug' | Article>;
  update(id: bigint, value: ArticleWriteInput): Promise<'missing' | 'duplicate_slug' | Article>;
  delete(id: bigint): Promise<'ok' | 'missing'>;
}

export function pubArticle(a: Article) {
  return {
    id: Number(a.id),
    title: a.title,
    slug: a.slug,
    category: a.category,
    excerpt: a.excerpt,
    content: a.content,
    cover_image: a.coverImage,
    author_name: a.authorName,
    status: a.status,
    published_at: a.publishedAt,
    created_at: a.createdAt,
    updated_at: a.updatedAt,
  };
}
