import { Router } from 'express';
import {
  createHealthController,
  type DatabaseHealthCheck,
  type ReadinessCheck,
} from '../controllers/health.controller.js';

export type { DatabaseHealthCheck };

export function createHealthRouter(checkDatabase: DatabaseHealthCheck, isDraining?: ReadinessCheck): Router {
  const router = Router();
  router.get('/health', createHealthController(checkDatabase, isDraining));
  return router;
}
