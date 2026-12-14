import { randomBytes } from 'node:crypto';
import { access, mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { extname, join } from 'node:path';
import { AppError } from '../utils/app-error.js';
import { contentTypeForExtension, hasValidProofSignature } from './payment.storage.js';

export interface MediaUploadFile {
  buffer: Buffer;
  originalname: string;
}

export interface StoredMediaFile {
  buffer: Buffer;
  contentType: string;
}

export interface UploadedMediaResult {
  filename: string;
  url: string;
}

export interface MediaStorage {
  save(file: MediaUploadFile): Promise<UploadedMediaResult>;
  open(filename: string): Promise<StoredMediaFile>;
}

const ALLOWED_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp']);
const SAFE_FILENAME_PATTERN = /^[a-f0-9]{32}\.(?:jpg|jpeg|png|webp)$/;

export class LocalMediaStorage implements MediaStorage {
  constructor(
    private readonly root: string,
    private readonly maxSize: number,
  ) {}

  async ensureReady(): Promise<void> {
    try {
      await mkdir(this.root, { recursive: true, mode: 0o755 });
      await access(this.root, constants.W_OK);
    } catch {
      throw new AppError('media storage is not writable', 500, false);
    }
  }

  async save(file: MediaUploadFile): Promise<UploadedMediaResult> {
    if (file.buffer.length === 0) throw new AppError('image file is required', 400);
    if (file.buffer.length > this.maxSize) throw new AppError('file too large', 400);
    const extension = extname(file.originalname).toLowerCase();
    if (!ALLOWED_EXTENSIONS.has(extension)) throw new AppError('invalid file extension', 400);
    if (!hasValidProofSignature(file.buffer)) throw new AppError('invalid file content', 400);

    try {
      await mkdir(this.root, { recursive: true, mode: 0o755 });
      const filename = `${randomBytes(16).toString('hex')}${extension}`;
      const target = join(this.root, filename);
      try {
        await writeFile(target, file.buffer, { flag: 'wx', mode: 0o644 });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
          await unlink(target).catch(() => undefined);
        }
        throw error;
      }
      return { filename, url: `/api/v1/media/${filename}` };
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError('could not store uploaded image', 500, false);
    }
  }

  async open(filename: string): Promise<StoredMediaFile> {
    if (!SAFE_FILENAME_PATTERN.test(filename)) {
      throw new AppError('media file not found', 404);
    }
    const target = join(this.root, filename);
    try {
      const buffer = await readFile(target);
      return { buffer, contentType: contentTypeForExtension(extname(filename)) };
    } catch {
      throw new AppError('media file not found', 404);
    }
  }
}
