import { Router } from 'express';
import { authenticate, requireRole } from '../middleware/auth.js';
import type { AuthService } from '../services/auth.service.js';
import { ticketControllers } from '../controllers/ticket.controller.js';
import type { TicketService } from '../services/ticket.service.js';

export function createTicketRouter(service: TicketService, auth: AuthService): Router {
  const router = Router();
  const controllers = ticketControllers(service);
  const customer = [authenticate(auth.tokenService), requireRole('customer')];
  router.get('/tickets', customer, controllers.list);
  router.get('/tickets/:id/qr', customer, controllers.qr);
  router.get('/tickets/:id', customer, controllers.detail);
  return router;
}
