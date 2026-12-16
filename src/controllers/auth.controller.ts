import type { RequestHandler } from 'express';
import { z } from 'zod';
import { AppError } from '../utils/app-error.js';
import type { AuthenticatedRequest } from '../middleware/auth.js';
import { sendSuccess } from '../utils/api-response.js';
import type { AuthService } from '../services/auth.service.js';
import { publicUser } from '../types/auth.types.js';

const registerSchema = z.object({ name: z.string(), email: z.string(), password: z.string() });
const loginSchema = z.object({ email: z.string(), password: z.string() });
const googleLoginSchema = z.object({
  firebase_token: z.string(),
});
const updateProfileSchema = z.object({ name: z.string(), email: z.string() });
const changePasswordSchema = z.object({ current_password: z.string(), new_password: z.string() });
const forgotPasswordSchema = z.object({ email: z.string() });
const resetPasswordSchema = z.object({ email: z.string(), code: z.string(), new_password: z.string() });
function parse<T>(schema: z.ZodType<T>, body: unknown): T { const result = schema.safeParse(body); if (!result.success) throw new AppError('invalid request', 400); return result.data; }
function responseData(result: { user: Parameters<typeof publicUser>[0]; token: string }, ttlSeconds: number) { return { user: publicUser(result.user), access_token: result.token, token_type: 'Bearer', expires_in: ttlSeconds }; }

export function createAuthController(service: AuthService): {
  providers: RequestHandler;
  register: RequestHandler;
  login: RequestHandler;
  googleLogin: RequestHandler;
  me: RequestHandler;
  updateMe: RequestHandler;
  changePassword: RequestHandler;
  forgotPassword: RequestHandler;
  resetPassword: RequestHandler;
} {
  return {
    providers: (_req, res) => {
      sendSuccess(res, 'auth providers retrieved', service.providers());
    },
    register: async (req, res) => { const body = parse(registerSchema, req.body); const result = await service.register(body.name, body.email, body.password); sendSuccess(res, 'registration successful', responseData(result, service.tokenService.ttlSeconds), 201); },
    login: async (req, res) => { const body = parse(loginSchema, req.body); const result = await service.login(body.email, body.password); sendSuccess(res, 'login successful', responseData(result, service.tokenService.ttlSeconds)); },
    googleLogin: async (req, res) => {
      const body = parse(googleLoginSchema, req.body);
      const result = await service.loginWithGoogle(body.firebase_token);
      sendSuccess(res, 'google login successful', responseData(result, service.tokenService.ttlSeconds));
    },
    me: async (req, res) => { const auth = (req as AuthenticatedRequest).auth; if (auth === undefined) throw new AppError('authentication required', 401); const user = await service.currentUser(auth.userId); sendSuccess(res, 'current user', { user: publicUser(user) }); },
    updateMe: async (req, res) => {
      const auth = (req as AuthenticatedRequest).auth;
      if (auth === undefined) throw new AppError('authentication required', 401);
      const body = parse(updateProfileSchema, req.body);
      const user = await service.updateProfile(auth.userId, body.name, body.email);
      sendSuccess(res, 'profile updated', { user: publicUser(user) });
    },
    changePassword: async (req, res) => {
      const auth = (req as AuthenticatedRequest).auth;
      if (auth === undefined) throw new AppError('authentication required', 401);
      const body = parse(changePasswordSchema, req.body);
      await service.changePassword(auth.userId, body.current_password, body.new_password);
      sendSuccess(res, 'password updated', { updated: true });
    },
    forgotPassword: async (req, res) => {
      const body = parse(forgotPasswordSchema, req.body);
      const result = await service.requestPasswordReset(body.email);
      sendSuccess(res, 'if an account exists for this email, a reset code has been issued', result);
    },
    resetPassword: async (req, res) => {
      const body = parse(resetPasswordSchema, req.body);
      await service.resetPassword(body.email, body.code, body.new_password);
      sendSuccess(res, 'password has been reset successfully', { reset: true });
    },
  };
}
