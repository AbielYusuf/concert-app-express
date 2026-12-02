import type { Express } from 'express';
import { createApp } from '../../src/app.js';
import type { DatabaseHealthCheck } from '../../src/controllers/health.controller.js';
import { testEnv } from './env.js';

export function createTestApp(
  checkDatabase: DatabaseHealthCheck = async () => true,
  isDraining: () => boolean = () => false,
): Express {
  return createApp({ env: testEnv(), checkDatabase, isDraining });
}
