import dotenv from 'dotenv';
import type { Server } from 'node:http';
import { dirname, join } from 'node:path';
import { createApp } from './app.js';
import { EnvironmentValidationError, loadEnv, type Env } from './config/env.js';
import { parseDurationMs, parseDurationSeconds } from './utils/duration.js';
import { logger } from './utils/logger.js';
import { checkDatabaseConnection, disconnectMysql, getMysqlPool } from './config/mysql.js';
import { MysqlUserRepository } from './repositories/user.repository.js';
import { AuthService, createTokenService } from './services/auth.service.js';
import { FirebaseAuthVerifier } from './services/providers/google-oauth.js';
import { MasterService } from './services/master.service.js';
import { MysqlArtistRepository, MysqlCategoryRepository, MysqlEventRepository } from './repositories/master.repository.js';
import { OrderService } from './services/order.service.js';
import { MysqlOrderRepository } from './repositories/order.repository.js';
import { DashboardService } from './services/dashboard.service.js';
import { MysqlDashboardRepository } from './repositories/dashboard.repository.js';
import { MysqlPaymentRepository } from './repositories/payment.repository.js';
import { LocalPaymentStorage } from './services/payment.storage.js';
import { LocalMediaStorage } from './services/media.storage.js';
import { PaymentService } from './services/payment.service.js';
import { HttpMidtransProvider } from './services/providers/midtrans-provider.js';
import { StaticQRISProvider } from './services/providers/static-qris.js';
import { MysqlTicketRepository } from './repositories/ticket.repository.js';
import { TicketService } from './services/ticket.service.js';
import { MysqlArticleRepository } from './repositories/article.repository.js';
import { ArticleService } from './services/article.service.js';
import { MysqlFavoriteRepository } from './repositories/favorite.repository.js';
import { FavoriteService } from './services/favorite.service.js';

dotenv.config({ quiet: true });

function reportFatal(message: string): void {
  logger.error('server_fatal', { reason: message });
  process.exitCode = 1;
}

async function startServer(): Promise<void> {
  let env: Env;
  try {
    env = loadEnv(process.env);
  } catch (error) {
    if (error instanceof EnvironmentValidationError) {
      reportFatal(error.message);
      return;
    }
    reportFatal('invalid environment configuration');
    return;
  }

  const ttlSeconds = parseDurationSeconds(env.jwtExpiration);
  const db = getMysqlPool(env.databaseUrl);
  const firebaseVerifier = new FirebaseAuthVerifier(env.firebaseProjectId);
  const authService = new AuthService(
    new MysqlUserRepository(db),
    createTokenService(env.jwtSecret, ttlSeconds),
    firebaseVerifier,
    env.nodeEnv !== 'production',
  );
  const masterService = new MasterService(new MysqlArtistRepository(db), new MysqlEventRepository(db), new MysqlCategoryRepository(db));
  const orderService = new OrderService(new MysqlOrderRepository(db), parseDurationMs(env.orderPendingTtl));
  const dashboardService = new DashboardService(new MysqlDashboardRepository(db));
  const ticketRepository = new MysqlTicketRepository(db);
  const paymentRepository = new MysqlPaymentRepository(db, ticketRepository);
  const paymentStorage = new LocalPaymentStorage(env.storagePath, env.paymentMaxUpload);
  const mediaStorage = new LocalMediaStorage(join(dirname(env.storagePath), 'media'), env.paymentMaxUpload);
  try {
    await paymentStorage.ensureReady();
    await mediaStorage.ensureReady();
  } catch (error) {
    await disconnectMysql();
    reportFatal(error instanceof Error ? error.message : 'storage is not writable');
    return;
  }
  if (!(await checkDatabaseConnection())) {
    await disconnectMysql();
    reportFatal('database connection failed');
    return;
  }
  const midtransProvider = new HttpMidtransProvider({
    serverKey: env.midtransServerKey,
    clientKey: env.midtransClientKey,
    isProduction: env.midtransIsProduction,
    ttlMs: parseDurationMs(env.orderPendingTtl),
  });
  const paymentService = new PaymentService(
    paymentRepository,
    new StaticQRISProvider(parseDurationMs(env.orderPendingTtl)),
    paymentStorage,
    { bankName: env.bankName, accountHolder: env.bankAccountHolder, accountNumber: env.bankAccountNumber },
    () => new Date(),
    midtransProvider,
  );
  const ticketService = new TicketService(ticketRepository);
  const articleService = new ArticleService(new MysqlArticleRepository(db));
  const favoriteService = new FavoriteService(new MysqlFavoriteRepository(db));
  let shuttingDown = false;
  const app = createApp({ env, checkDatabase: checkDatabaseConnection, isDraining: () => shuttingDown, authService, masterService, orderService, dashboardService, paymentService, ticketService, mediaStorage, articleService, favoriteService });
  const server = app.listen(env.port, () => {
    logger.info('server_listening', { port: env.port, database: env.databaseName });
    if (firebaseVerifier.configured) {
      void firebaseVerifier.warmUp();
    }
  });
  server.requestTimeout = 30_000;
  server.headersTimeout = 10_000;
  server.keepAliveTimeout = 5_000;

  const shutdown = async (signal: NodeJS.Signals): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info('server_shutdown_started', { signal });
    const forceExit = setTimeout(() => {
      logger.error('server_shutdown_timeout');
      process.exit(1);
    }, 10_000);
    forceExit.unref();
    try {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => error ? reject(error) : resolve());
        server.closeIdleConnections();
      });
      await disconnectMysql();
      logger.info('server_shutdown_complete');
    } catch (error) {
      reportFatal(`shutdown failed: ${error instanceof Error ? error.message : 'unknown error'}`);
    } finally {
      clearTimeout(forceExit);
    }
  };

  server.on('error', (error) => {
    reportFatal(`server listen failed: ${error.message}`);
    void disconnectMysql();
  });
  process.on('SIGINT', () => { void shutdown('SIGINT'); });
  process.on('SIGTERM', () => { void shutdown('SIGTERM'); });
  process.on('unhandledRejection', (reason) => {
    process.exitCode = 1;
    logger.error('unhandled_rejection', { error: reason });
    void shutdown('SIGTERM');
  });
  process.on('uncaughtException', (error) => {
    process.exitCode = 1;
    logger.error('uncaught_exception', { error });
    void shutdown('SIGTERM');
  });
}

void startServer().catch(async (error: unknown) => {
  await disconnectMysql();
  reportFatal(error instanceof Error ? error.message : 'startup failed');
});
