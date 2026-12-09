import { Router } from 'express';
import { authenticate, requireRole } from '../middleware/auth.js';
import type { AuthService } from '../services/auth.service.js';
import type { MasterService } from '../services/master.service.js';
import { masterControllers } from '../controllers/master.controller.js';

export function createMasterRouter(service: MasterService, auth: AuthService): Router {
  const router = Router();
  const controllers = masterControllers(service);
  const admin = [authenticate(auth.tokenService), requireRole('admin')];

  router.get('/artists', controllers.artistList);
  router.get('/artists/:id', controllers.artistDetail);
  router.get('/events', controllers.eventList);
  router.get('/events/:id', controllers.eventDetail);
  router.get('/events/:id/ticket-categories', controllers.cats);
  router.get('/events/:id/seats', controllers.occupiedSeats);
  router.post('/admin/artists', admin, controllers.artistCreate);
  router.put('/admin/artists/:id', admin, controllers.artistUpdate);
  router.delete('/admin/artists/:id', admin, controllers.artistDelete);
  router.get('/admin/events', admin, controllers.adminEventList);
  router.post('/admin/events', admin, controllers.eventCreate);
  router.put('/admin/events/:id', admin, controllers.eventUpdate);
  router.delete('/admin/events/:id', admin, controllers.eventDelete);
  router.put('/admin/events/:id/sales-status', admin, controllers.sales);
  router.put('/admin/events/:id/artists', admin, controllers.artists);
  router.get('/admin/events/:id/ticket-categories', admin, controllers.cats);
  router.get('/admin/events/:id/availability', admin, controllers.availability);
  router.post('/admin/events/:id/ticket-categories', admin, controllers.catCreate);
  router.put('/admin/ticket-categories/:categoryId', admin, controllers.catUpdate);
  router.delete('/admin/ticket-categories/:categoryId', admin, controllers.catDelete);
  return router;
}
