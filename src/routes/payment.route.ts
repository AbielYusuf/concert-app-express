import { Router, type RequestHandler } from 'express';
import { authenticate, requireRole, type AuthenticatedRequest } from '../middleware/auth.js';
import { paymentProofUpload } from '../middleware/payment-upload.js';
import { AppError } from '../utils/app-error.js';
import type { AuthService } from '../services/auth.service.js';
import { id } from '../types/order.types.js';
import { paymentControllers } from '../controllers/payment.controller.js';
import type { PaymentService } from '../services/payment.service.js';

const validProofOrderId: RequestHandler = (req, _res, next) => {
  if (id(String(req.params.id)) === null) {
    next(new AppError('invalid order id', 400));
    return;
  }
  next();
};

export function createPaymentRouter(service: PaymentService, auth: AuthService, maxUpload: number): Router {
  const router = Router();
  const controllers = paymentControllers(service);
  const customer = [authenticate(auth.tokenService), requireRole('customer')];
  const admin = [authenticate(auth.tokenService), requireRole('admin')];
  const authorizeProofUpload: RequestHandler = async (req, _res, next) => {
    try {
      const authenticated = req as AuthenticatedRequest;
      if (authenticated.auth === undefined) throw new AppError('authentication required', 401);
      await service.assertProofOrderOwnership(authenticated.auth.userId, id(String(req.params.id))!);
      next();
    } catch (error) {
      next(error);
    }
  };

  router.get('/payments/methods', customer, controllers.methods);
  router.post('/payments/midtrans/notification', controllers.midtransNotification);
  router.post('/orders/:id/payment', customer, controllers.initiate);
  router.post('/orders/:id/payment/sync', customer, controllers.syncMidtrans);
  router.post('/orders/:id/payment/proof', customer, validProofOrderId, authorizeProofUpload, paymentProofUpload(maxUpload), controllers.proof);
  router.get('/orders/:id/payment/qr', customer, controllers.qr);
  router.get('/orders/:id/payment', customer, controllers.detail);
  router.get('/admin/payments', admin, controllers.adminList);
  router.get('/admin/payments/:id/proof', admin, controllers.adminProof);
  router.get('/admin/payments/:id', admin, controllers.adminDetail);
  router.post('/admin/payments/:id/verify', admin, controllers.verify);
  return router;
}
