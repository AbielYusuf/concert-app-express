import { Router } from 'express';
import { authenticate } from '../middleware/auth.js';
import type { AuthService } from '../services/auth.service.js';
import type { FavoriteService } from '../services/favorite.service.js';
import { favoriteControllers } from '../controllers/favorite.controller.js';

export function createFavoriteRouter(service: FavoriteService, auth: AuthService): Router {
  const router = Router();
  const controllers = favoriteControllers(service);
  const authMiddleware = authenticate(auth.tokenService);

  router.get('/favorites', authMiddleware, controllers.list);
  router.post('/favorites/:eventId', authMiddleware, controllers.add);
  router.delete('/favorites/:eventId', authMiddleware, controllers.remove);

  return router;
}
