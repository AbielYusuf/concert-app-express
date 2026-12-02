import { Router } from 'express';
import { authenticate, requireRole } from '../middleware/auth.js';
import type { AuthService } from '../services/auth.service.js';
import { orderControllers } from '../controllers/order.controller.js';
import type { OrderService } from '../services/order.service.js';

export function createOrderRouter(service: OrderService, auth: AuthService): Router {
  const router = Router();
  const controllers = orderControllers(service);
  const customer = [authenticate(auth.tokenService), requireRole('customer')];
  const admin = [authenticate(auth.tokenService), requireRole('admin')];
  router.post('/orders', customer, controllers.create);
  router.get('/orders', customer, controllers.list);
  router.get('/orders/:id', customer, controllers.detail);
  router.get('/admin/orders', admin, controllers.adminList);
  router.get('/admin/orders/:id', admin, controllers.adminDetail);
  return router;
}
