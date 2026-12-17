import cors from 'cors';
import express, { type Express } from 'express';
import helmet from 'helmet';
import type { Env } from './config/env.js';
import { errorHandler } from './middleware/error-handler.js';
import { createRequestContext } from './middleware/request-context.js';
import { createRateLimitMiddleware } from './middleware/rate-limit.js';
import { notFoundHandler } from './middleware/not-found.js';
import type { DatabaseHealthCheck } from './controllers/health.controller.js';
import { createApiRouter } from './routes/index.js';
import type { AuthService } from './services/auth.service.js';
import type { MasterService } from './services/master.service.js';
import type { OrderService } from './services/order.service.js';
import type { DashboardService } from './services/dashboard.service.js';
import type { PaymentService } from './services/payment.service.js';
import type { TicketService } from './services/ticket.service.js';
import type { MediaStorage } from './services/media.storage.js';
import type { ArticleService } from './services/article.service.js';
import type { FavoriteService } from './services/favorite.service.js';

const JSON_BODY_LIMIT = '1mb';

export interface CreateAppOptions {
  env: Env;
  checkDatabase: DatabaseHealthCheck;
  isDraining?: () => boolean;
  authService?: AuthService;
  masterService?: MasterService;
  orderService?: OrderService;
  dashboardService?: DashboardService;
  paymentService?: PaymentService;
  ticketService?: TicketService;
  mediaStorage?: MediaStorage;
  articleService?: ArticleService;
  favoriteService?: FavoriteService;
}

/**
 * Builds the Express application without binding a port, which keeps it
 * directly testable with Supertest.
 */
export function createApp({ env, checkDatabase, isDraining, authService, masterService, orderService, dashboardService, paymentService, ticketService, mediaStorage, articleService, favoriteService }: CreateAppOptions): Express {
  const app = express();

  if (env.trustProxyHops > 0) app.set('trust proxy', env.trustProxyHops);
  app.use(createRequestContext());
  app.disable('x-powered-by');
  app.use(helmet());
  app.use(
    cors({
      // Exact-match allow-list. Requests without an Origin header (health
      // probes, server-to-server) pass through without CORS headers.
      origin: (origin, callback) => {
        const devOrigins = [
          'http://localhost:3000',
          'http://127.0.0.1:3000',
          'http://localhost:8081',
          'http://127.0.0.1:8081',
        ];
        const allowed =
          origin === undefined ||
          origin === env.frontendOrigin ||
          (env.nodeEnv === 'development' && devOrigins.includes(origin));
        callback(null, allowed);
      },
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowedHeaders: ['Origin', 'Content-Type', 'Accept', 'Authorization'],
      exposedHeaders: ['X-Request-ID'],
      credentials: false,
      optionsSuccessStatus: 204,
    }),
  );
  app.use(createRateLimitMiddleware({
    enabled: env.rateLimitEnabled,
    windowSeconds: env.rateLimitWindowSeconds,
    limits: {
      auth: env.rateLimitAuthMax,
      upload: env.rateLimitUploadMax,
      order: env.rateLimitOrderMax,
      public: env.rateLimitPublicMax,
      general: env.rateLimitGeneralMax,
    },
  }));
  app.use(express.json({ limit: JSON_BODY_LIMIT, strict: true }));

  const apiOptions = {
    checkDatabase,
    ...(isDraining === undefined ? {} : { isDraining }),
    paymentMaxUpload: env.paymentMaxUpload,
    ...(authService === undefined ? {} : { authService }),
    ...(masterService === undefined ? {} : { masterService }),
    ...(orderService === undefined ? {} : { orderService }),
    ...(dashboardService === undefined ? {} : { dashboardService }),
    ...(paymentService === undefined ? {} : { paymentService }),
    ...(ticketService === undefined ? {} : { ticketService }),
    ...(mediaStorage === undefined ? {} : { mediaStorage }),
    ...(articleService === undefined ? {} : { articleService }),
    ...(favoriteService === undefined ? {} : { favoriteService }),
  };
  app.use('/api/v1', createApiRouter(apiOptions));

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
