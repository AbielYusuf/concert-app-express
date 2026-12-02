import { Router } from 'express';
import { authenticate, requireRole } from '../middleware/auth.js';
import type { AuthService } from '../services/auth.service.js';
import { dashboardControllers } from '../controllers/dashboard.controller.js';
import type { DashboardService } from '../services/dashboard.service.js';

export function createDashboardRouter(service: DashboardService, auth: AuthService): Router {
  const router = Router();
  const controllers = dashboardControllers(service);
  const admin = [authenticate(auth.tokenService), requireRole('admin')];
  router.get('/admin/dashboard', admin, controllers.summary);
  return router;
}
