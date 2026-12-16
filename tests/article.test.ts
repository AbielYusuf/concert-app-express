import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { AuthService, createTokenService } from '../src/services/auth.service.js';
import { ArticleService } from '../src/services/article.service.js';
import type { Article, ArticleRepository, ArticleWriteInput } from '../src/types/article.types.js';
import { testEnv } from './helpers/env.js';

function createMemoryArticleRepo(): ArticleRepository {
  const store = new Map<bigint, Article>();
  let seq = 1n;

  return {
    async listPublic(q, category, limit, offset) {
      let items = [...store.values()].filter((a) => a.status === 'published');
      if (category) items = items.filter((a) => a.category === category);
      if (q) items = items.filter((a) => a.title.toLowerCase().includes(q.toLowerCase()));
      return { items: items.slice(offset, offset + limit), total: items.length };
    },
    async getBySlugPublic(slug) {
      return [...store.values()].find((a) => a.slug === slug && a.status === 'published') ?? null;
    },
    async listAdmin(q, status, category, limit, offset) {
      let items = [...store.values()];
      if (status) items = items.filter((a) => a.status === status);
      if (category) items = items.filter((a) => a.category === category);
      if (q) items = items.filter((a) => a.title.toLowerCase().includes(q.toLowerCase()));
      return { items: items.slice(offset, offset + limit), total: items.length };
    },
    async getById(id) {
      return store.get(id) ?? null;
    },
    async create(value: ArticleWriteInput) {
      if ([...store.values()].some((a) => a.slug === value.slug)) return 'duplicate_slug';
      const now = new Date('2026-12-16T00:00:00Z');
      const created: Article = { id: seq++, ...value, createdAt: now, updatedAt: now };
      store.set(created.id, created);
      return created;
    },
    async update(id, value) {
      const existing = store.get(id);
      if (!existing) return 'missing';
      if ([...store.values()].some((a) => a.id !== id && a.slug === value.slug)) return 'duplicate_slug';
      const updated: Article = { ...existing, ...value, updatedAt: new Date('2026-12-16T01:00:00Z') };
      store.set(id, updated);
      return updated;
    },
    async delete(id) {
      return store.delete(id) ? 'ok' : 'missing';
    },
  };
}

function setup() {
  const tokens = createTokenService('article-test-secret-which-is-long-enough', 3600);
  const auth = new AuthService(
    { findByEmail: async () => null, findById: async () => null, countByEmail: async () => 0, create: async () => { throw new Error('unused'); } },
    tokens,
  );
  const service = new ArticleService(createMemoryArticleRepo(), () => new Date('2026-12-16T10:00:00Z'));
  const app = createApp({
    env: testEnv(),
    checkDatabase: async () => true,
    authService: auth,
    articleService: service,
  });
  return {
    app,
    admin: tokens.generate(1n, 'admin'),
    customer: tokens.generate(2n, 'customer'),
  };
}

describe('articles CMS endpoints', () => {
  it('enforces admin role on management routes and auto-generates slug & excerpt', async () => {
    const { app, admin, customer } = setup();

    expect((await request(app).post('/api/v1/admin/articles').send({ title: 'Test', content: 'Body' })).status).toBe(401);
    expect(
      (await request(app).post('/api/v1/admin/articles').set('Authorization', `Bearer ${customer}`).send({ title: 'Test', content: 'Body' })).status,
    ).toBe(403);

    const draft = await request(app)
      .post('/api/v1/admin/articles')
      .set('Authorization', `Bearer ${admin}`)
      .send({
        title: 'Z FEST Backstage Stories!',
        category: 'Artist Spotlight',
        content: '## Behind The Stage\nCerita eksklusif persiapan panggung utama Z FEST tahun ini.',
        status: 'draft',
      });

    expect(draft.status).toBe(201);
    expect(draft.body.data).toMatchObject({
      slug: 'z-fest-backstage-stories',
      category: 'Artist Spotlight',
      status: 'draft',
      published_at: null,
    });
    expect(draft.body.data.excerpt).toContain('Behind The Stage');

    // Draft must not appear on public endpoints
    const pubList = await request(app).get('/api/v1/articles');
    expect(pubList.status).toBe(200);
    expect(pubList.body.data).toHaveLength(0);
    expect((await request(app).get('/api/v1/articles/z-fest-backstage-stories')).status).toBe(404);

    // Publish via PUT
    const published = await request(app)
      .put(`/api/v1/admin/articles/${draft.body.data.id}`)
      .set('Authorization', `Bearer ${admin}`)
      .send({
        title: 'Z FEST Backstage Stories!',
        slug: 'z-fest-backstage-stories',
        category: 'Artist Spotlight',
        content: 'Isi artikel yang sudah siap tayang.',
        cover_image: '/api/v1/media/abcdef0123456789abcdef0123456789.jpg',
        status: 'published',
      });

    expect(published.status).toBe(200);
    expect(published.body.data.status).toBe('published');
    expect(published.body.data.published_at).toBe('2026-12-16T10:00:00.000Z');

    // Now visible on public list and detail
    expect((await request(app).get('/api/v1/articles')).body.data).toHaveLength(1);
    const pubDetail = await request(app).get('/api/v1/articles/z-fest-backstage-stories');
    expect(pubDetail.status).toBe(200);
    expect(pubDetail.body.data.title).toBe('Z FEST Backstage Stories!');
  });

  it('rejects duplicate slugs and unsafe cover URLs, and supports delete', async () => {
    const { app, admin } = setup();

    const first = await request(app)
      .post('/api/v1/admin/articles')
      .set('Authorization', `Bearer ${admin}`)
      .send({ title: 'Festival Guide', content: 'Konten panduan.', status: 'published' });
    expect(first.status).toBe(201);

    const dup = await request(app)
      .post('/api/v1/admin/articles')
      .set('Authorization', `Bearer ${admin}`)
      .send({ title: 'Festival Guide', content: 'Duplikat slug.' });
    expect(dup.status).toBe(409);

    const badImg = await request(app)
      .post('/api/v1/admin/articles')
      .set('Authorization', `Bearer ${admin}`)
      .send({ title: 'Other', content: 'Body', cover_image: 'javascript:alert(1)' });
    expect(badImg.status).toBe(400);

    const del = await request(app)
      .delete(`/api/v1/admin/articles/${first.body.data.id}`)
      .set('Authorization', `Bearer ${admin}`);
    expect(del.status).toBe(200);
    expect((await request(app).delete(`/api/v1/admin/articles/${first.body.data.id}`).set('Authorization', `Bearer ${admin}`)).status).toBe(404);
  });
});
