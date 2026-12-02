import type { RequestHandler } from 'express';
import { sendSuccess } from '../utils/api-response.js';
import type { DashboardService } from '../services/dashboard.service.js';

export function dashboardControllers(service: DashboardService) {
  const summary: RequestHandler = async (_req, res) => {
    sendSuccess(res, 'dashboard retrieved', await service.summary());
  };
  return { summary };
}
