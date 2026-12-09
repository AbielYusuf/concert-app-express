import type { RequestHandler, Response } from 'express';
import { parsePagination } from '../utils/pagination.js';
import type { AuthenticatedRequest } from '../middleware/auth.js';
import { sendSuccess } from '../utils/api-response.js';
import { AppError } from '../utils/app-error.js';
import { id } from '../types/order.types.js';
import { adminPayment, customerPayment } from '../types/payment.types.js';
import { parsePaymentInitiation, parsePaymentStatus, parseVerification } from '../utils/payment.validator.js';
import type { PaymentService } from '../services/payment.service.js';

function authenticated(req: AuthenticatedRequest): { userId: bigint; role: 'customer' | 'admin' } {
  if (req.auth === undefined) throw new AppError('authentication required', 401);
  return req.auth;
}

function paymentId(req: AuthenticatedRequest): bigint {
  const value = id(String(req.params.id));
  if (value === null) throw new AppError('invalid payment id', 400);
  return value;
}

export function paymentControllers(service: PaymentService) {
  const methods: RequestHandler = (_req, res) => {
    sendSuccess(res, 'payment methods retrieved', service.methods());
  };

  const initiate: RequestHandler = async (req: AuthenticatedRequest, res: Response) => {
    const auth = authenticated(req);
    const orderId = id(String(req.params.id));
    if (orderId === null) throw new AppError('invalid order id', 400);
    const method = parsePaymentInitiation(req.body);
    const payment = await service.initiate(auth.userId, orderId, method);
    sendSuccess(res, 'payment initiated', customerPayment(payment), 201);
  };

  const proof: RequestHandler = async (req: AuthenticatedRequest, res: Response) => {
    const auth = authenticated(req);
    const orderId = id(String(req.params.id));
    if (orderId === null) throw new AppError('invalid order id', 400);
    if (req.file === undefined) throw new AppError('payment proof is required', 400);
    const payment = await service.proof(auth.userId, orderId, { buffer: req.file.buffer, originalname: req.file.originalname });
    sendSuccess(res, 'payment proof uploaded', customerPayment(payment), 201);
  };

  const detail: RequestHandler = async (req: AuthenticatedRequest, res: Response) => {
    const auth = authenticated(req);
    const orderId = id(String(req.params.id));
    if (orderId === null) throw new AppError('invalid order id', 400);
    const payment = await service.detail(auth.userId, orderId);
    sendSuccess(res, 'payment retrieved', customerPayment(payment));
  };

  const qr: RequestHandler = async (req: AuthenticatedRequest, res: Response) => {
    const auth = authenticated(req);
    const orderId = id(String(req.params.id));
    if (orderId === null) throw new AppError('invalid order id', 400);
    const png = await service.qrPng(auth.userId, orderId);
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    res.status(200).end(png);
  };

  const adminList: RequestHandler = async (req, res) => {
    const { page, perPage } = parsePagination(req.query);
    const status = parsePaymentStatus(req.query.status);
    const result = await service.adminList(status, page, perPage);
    sendSuccess(res, 'payments retrieved', result.items.map(adminPayment), 200, { page: result.page, per_page: result.per, total: result.total });
  };

  const adminDetail: RequestHandler = async (req: AuthenticatedRequest, res: Response) => {
    const payment = await service.adminDetail(paymentId(req));
    sendSuccess(res, 'payment retrieved', adminPayment(payment));
  };

  const adminProof: RequestHandler = async (req: AuthenticatedRequest, res: Response) => {
    const proof = await service.adminProof(paymentId(req));
    res.setHeader('Content-Type', proof.contentType);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Disposition', `inline; filename="payment-proof${proof.extension}"`);
    res.status(200).end(proof.buffer);
  };

  const verify: RequestHandler = async (req: AuthenticatedRequest, res: Response) => {
    const auth = authenticated(req);
    const targetPaymentId = paymentId(req);
    const input = parseVerification(req.body);
    const payment = await service.verify(targetPaymentId, auth.userId, input.action, input.rejectionReason);
    sendSuccess(res, input.action === 'approve' ? 'payment approved' : 'payment rejected', adminPayment(payment));
  };

  const syncMidtrans: RequestHandler = async (req: AuthenticatedRequest, res: Response) => {
    const auth = authenticated(req);
    const orderId = id(String(req.params.id));
    if (orderId === null) throw new AppError('invalid order id', 400);
    const payment = await service.syncMidtrans(auth.userId, orderId);
    sendSuccess(res, 'payment status synced', customerPayment(payment));
  };

  const midtransNotification: RequestHandler = async (req, res) => {
    const result = await service.handleMidtransNotification(req.body);
    sendSuccess(res, 'notification processed', result);
  };

  return { methods, initiate, proof, detail, qr, syncMidtrans, midtransNotification, adminList, adminDetail, adminProof, verify };
}
