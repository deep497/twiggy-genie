import type { NextFunction, Request, Response } from 'express';
import { verifyUserToken } from '../../domain/auth.js';
import { AppError } from '../../domain/errors.js';

export interface AuthenticatedRequest extends Request {
  userId?: string;
}

export async function requireAuth(
  req: AuthenticatedRequest,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    next(new AppError(401, 'UNAUTHORIZED', 'Missing or malformed Authorization Bearer token.'));
    return;
  }

  const token = header.slice('Bearer '.length).trim();
  if (!token) {
    next(new AppError(401, 'UNAUTHORIZED', 'Authorization Bearer token is empty.'));
    return;
  }

  const { userId } = await verifyUserToken(token);
  req.userId = userId;
  next();
}
