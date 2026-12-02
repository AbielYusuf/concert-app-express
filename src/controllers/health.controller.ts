import type { RequestHandler } from 'express';
import type { HealthData } from '../types/api.js';

export type DatabaseHealthCheck = () => Promise<boolean>;
export type ReadinessCheck = () => boolean;

/**
 * Health check factory. The database probe is injected so HTTP tests never
 * require a running MySQL instance or the Go application's database.
 *
 * Response intentionally matches the Go backend:
 *   200 { success: true,  message: "concert API is active", data: { database: "connected" } }
 *   503 { success: false, message: "concert API is active", data: { database: "disconnected" } }
 */
export function createHealthController(checkDatabase: DatabaseHealthCheck, isDraining: ReadinessCheck = () => false): RequestHandler {
  return async (_req, res) => {
    let connected = false;
    try {
      connected = !isDraining() && await checkDatabase();
    } catch {
      connected = false;
    }

    const data: HealthData = { database: connected ? 'connected' : 'disconnected' };
    res.status(connected ? 200 : 503).json({
      success: connected,
      message: 'concert API is active',
      data,
    });
  };
}
