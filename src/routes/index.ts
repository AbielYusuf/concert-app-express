import { Router } from 'express';
import {
  createHealthRouter,
  type DatabaseHealthCheck,
} from './health.route.js';
import { createAuthRouter } from './auth.route.js';
import type { AuthService } from '../services/auth.service.js';
import { createMasterRouter } from './master.route.js';
import type { MasterService } from '../services/master.service.js';
import { createOrderRouter } from './order.route.js';
import type { OrderService } from '../services/order.service.js';
import { createDashboardRouter } from './dashboard.route.js';
import type { DashboardService } from '../services/dashboard.service.js';
import { createPaymentRouter } from './payment.route.js';
import type { PaymentService } from '../services/payment.service.js';
import { createTicketRouter } from './ticket.route.js';
import type { TicketService } from '../services/ticket.service.js';
import { createMediaRouter } from './media.route.js';
import type { MediaStorage } from '../services/media.storage.js';
import { createArticleRouter } from './article.route.js';
import type { ArticleService } from '../services/article.service.js';
import { createFavoriteRouter } from './favorite.route.js';
import type { FavoriteService } from '../services/favorite.service.js';

export interface ApiRouterOptions {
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
  paymentMaxUpload?: number;
}

export function createApiRouter(options: ApiRouterOptions): Router {
  const router = Router();
  router.use(createHealthRouter(options.checkDatabase, options.isDraining));
  if (options.authService !== undefined) router.use('/auth', createAuthRouter(options.authService));
  if (options.authService !== undefined && options.masterService !== undefined) router.use(createMasterRouter(options.masterService, options.authService));
  if (options.authService !== undefined && options.orderService !== undefined) router.use(createOrderRouter(options.orderService, options.authService));
  if (options.authService !== undefined && options.dashboardService !== undefined) router.use(createDashboardRouter(options.dashboardService, options.authService));
  if (options.authService !== undefined && options.paymentService !== undefined) router.use(createPaymentRouter(options.paymentService, options.authService, options.paymentMaxUpload ?? 5_242_880));
  if (options.authService !== undefined && options.ticketService !== undefined) router.use(createTicketRouter(options.ticketService, options.authService));
  if (options.authService !== undefined && options.mediaStorage !== undefined) router.use(createMediaRouter(options.mediaStorage, options.authService, options.paymentMaxUpload ?? 5_242_880));
  if (options.authService !== undefined && options.articleService !== undefined) router.use(createArticleRouter(options.articleService, options.authService));
  if (options.authService !== undefined && options.favoriteService !== undefined) router.use(createFavoriteRouter(options.favoriteService, options.authService));
  return router;
}
