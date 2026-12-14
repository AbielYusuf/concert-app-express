import type { RequestHandler } from 'express';
import multer, { MulterError } from 'multer';
import { AppError } from '../utils/app-error.js';

export function mediaImageUpload(maxSize: number): RequestHandler {
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: maxSize, files: 1, fields: 0, parts: 2 },
  }).single('file');

  return (req, res, next) => {
    upload(req, res, (error) => {
      if (error instanceof MulterError) {
        next(new AppError(error.code === 'LIMIT_FILE_SIZE' ? 'file too large' : 'image file is required', 400));
        return;
      }
      if (error !== undefined && error !== null) {
        next(error);
        return;
      }
      next();
    });
  };
}
