import { Router, type RequestHandler } from 'express';
import { authenticate, requireRole } from '../middleware/auth.js';
import { mediaImageUpload } from '../middleware/media-upload.js';
import type { AuthService } from '../services/auth.service.js';
import type { MediaStorage } from '../services/media.storage.js';
import { sendSuccess } from '../utils/api-response.js';
import { AppError } from '../utils/app-error.js';

export function createMediaRouter(storage: MediaStorage, auth: AuthService, maxUpload: number): Router {
  const router = Router();
  const admin = [authenticate(auth.tokenService), requireRole('admin')];

  const uploadHandler: RequestHandler = async (req, res) => {
    const file = (req as { file?: Express.Multer.File }).file;
    if (file === undefined) {
      throw new AppError('image file is required', 400);
    }
    const uploaded = await storage.save({ buffer: file.buffer, originalname: file.originalname });
    sendSuccess(res, 'media uploaded', uploaded, 201);
  };

  const serveHandler: RequestHandler = async (req, res) => {
    const filename = String(req.params.filename ?? '');
    const stored = await storage.open(filename);
    res.setHeader('Content-Type', stored.contentType);
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.status(200).send(stored.buffer);
  };

  router.post('/admin/uploads', admin, mediaImageUpload(maxUpload), uploadHandler);
  router.get('/media/:filename', serveHandler);
  return router;
}
