import { Router } from 'express';
import { authenticate } from '../middleware/auth.js';
import type { AuthService } from '../services/auth.service.js';
import { createAuthController } from '../controllers/auth.controller.js';

export function createAuthRouter(service: AuthService): Router {
  const router = Router();
  const controller = createAuthController(service);
  router.get('/providers', controller.providers);
  router.post('/register', controller.register);
  router.post('/login', controller.login);
  router.post('/google', controller.googleLogin);
  router.post('/forgot-password', controller.forgotPassword);
  router.post('/reset-password', controller.resetPassword);
  router.get('/me', authenticate(service.tokenService), controller.me);
  router.patch('/me', authenticate(service.tokenService), controller.updateMe);
  router.put('/me/password', authenticate(service.tokenService), controller.changePassword);
  return router;
}
