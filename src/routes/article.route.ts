import { Router } from 'express';
import { authenticate, requireRole } from '../middleware/auth.js';
import type { AuthService } from '../services/auth.service.js';
import type { ArticleService } from '../services/article.service.js';
import { articleControllers } from '../controllers/article.controller.js';

export function createArticleRouter(service: ArticleService, auth: AuthService): Router {
  const router = Router();
  const controllers = articleControllers(service);
  const admin = [authenticate(auth.tokenService), requireRole('admin')];

  router.get('/articles', controllers.publicList);
  router.get('/articles/:slug', controllers.publicDetail);

  router.get('/admin/articles', admin, controllers.adminList);
  router.get('/admin/articles/:id', admin, controllers.adminDetail);
  router.post('/admin/articles', admin, controllers.adminCreate);
  router.put('/admin/articles/:id', admin, controllers.adminUpdate);
  router.delete('/admin/articles/:id', admin, controllers.adminDelete);

  return router;
}
