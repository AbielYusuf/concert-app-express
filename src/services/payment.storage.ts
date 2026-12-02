import { randomBytes } from 'node:crypto';
import { access, mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { AppError } from '../utils/app-error.js';
import { logger } from '../utils/logger.js';

export interface ProofUpload {
  buffer: Buffer;
  originalname: string;
}

export interface StoredProof {
  buffer: Buffer;
  contentType: string;
  extension: string;
}

export interface PaymentStorage {
  save(file: ProofUpload): Promise<string>;
  open(proofPath: string): Promise<StoredProof>;
  delete(proofPath: string): Promise<void>;
}

const ALLOWED_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp']);

export function hasValidProofSignature(buffer: Buffer): boolean {
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  const isPng = buffer.length >= png.length && png.every((byte, index) => buffer[index] === byte);
  const isJpeg = buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  const isWebp = buffer.length >= 12 && buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP';
  return isPng || isJpeg || isWebp;
}

export function contentTypeForExtension(extension: string): string {
  switch (extension.toLowerCase()) {
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.png':
      return 'image/png';
    case '.webp':
      return 'image/webp';
    default:
      return 'application/octet-stream';
  }
}

export class LocalPaymentStorage implements PaymentStorage {
  constructor(
    private readonly root: string,
    private readonly maxSize: number,
  ) {}

  async ensureReady(): Promise<void> {
    try {
      await mkdir(this.root, { recursive: true, mode: 0o750 });
      await access(this.root, constants.W_OK);
    } catch {
      throw new AppError('payment proof storage is not writable', 500, false);
    }
  }

  async save(file: ProofUpload): Promise<string> {
    if (file.buffer.length > this.maxSize) throw new AppError('file too large', 400);
    const extension = extname(file.originalname).toLowerCase();
    if (!ALLOWED_EXTENSIONS.has(extension)) throw new AppError('invalid file extension', 400);
    if (!hasValidProofSignature(file.buffer)) throw new AppError('invalid file content', 400);

    try {
      await mkdir(this.root, { recursive: true, mode: 0o750 });
      const filename = `${randomBytes(16).toString('hex')}${extension}`;
      const target = join(this.root, filename);
      try {
        await writeFile(target, file.buffer, { flag: 'wx', mode: 0o600 });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
          await unlink(target).catch(() => undefined);
        }
        throw error;
      }
      return target.replaceAll('\\', '/');
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError('could not store payment proof', 500, false);
    }
  }

  async open(proofPath: string): Promise<StoredProof> {
    const target = this.resolveProofPath(proofPath);
    try {
      const buffer = await readFile(target);
      const extension = extname(target).toLowerCase();
      return { buffer, contentType: contentTypeForExtension(extension), extension };
    } catch (error) {
      logger.warn('proof_read_failed', { error });
      throw new AppError('payment proof not found', 404);
    }
  }

  async delete(proofPath: string): Promise<void> {
    const target = this.resolveProofPath(proofPath);
    try {
      await unlink(target);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }

  private resolveProofPath(proofPath: string): string {
    const root = resolve(this.root);
    const target = resolve(proofPath);
    const rel = relative(root, target);
    if (rel.length === 0 || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
      throw new AppError('payment proof not found', 404);
    }
    return target;
  }
}
