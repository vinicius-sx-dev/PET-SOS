import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { HttpError } from '../lib/errors.js';

export type Role = 'OWNER' | 'ADMIN' | 'CUSTOMER';
export type AuthUser = { id: string; role: Role; customerId?: string };
declare module 'express-serve-static-core' { interface Request { user?: AuthUser } }

export function authenticate(req: Request, _res: Response, next: NextFunction) {
  const token = req.header('authorization')?.replace(/^Bearer\s+/i, '');
  if (!token) return next(new HttpError(401, 'UNAUTHORIZED', 'Autenticação necessária.'));
  try {
    const payload = jwt.verify(token, process.env.JWT_ACCESS_SECRET!) as jwt.JwtPayload;
    if (typeof payload.sub !== 'string' || !['OWNER', 'ADMIN', 'CUSTOMER'].includes(String(payload.role))) throw new Error('invalid token');
    req.user = { id: payload.sub, role: payload.role as Role, ...(typeof payload.customerId === 'string' ? { customerId: payload.customerId } : {}) };
    next();
  } catch { next(new HttpError(401, 'UNAUTHORIZED', 'Sessão inválida ou expirada.')); }
}

export function allowRoles(...roles: Role[]) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.user || !roles.includes(req.user.role)) return next(new HttpError(403, 'FORBIDDEN', 'Você não tem permissão para esta operação.'));
    next();
  };
}
