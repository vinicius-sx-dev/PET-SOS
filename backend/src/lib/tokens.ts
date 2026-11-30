import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import type { Role } from '../middleware/auth.js';

export function issueAccessToken(user: { id: string; role: Role; customerId?: string }) {
  const secret = process.env.JWT_ACCESS_SECRET;
  if (!secret) throw new Error('JWT_ACCESS_SECRET is required');
  const expiresIn = (process.env.ACCESS_TOKEN_TTL ?? '15m') as NonNullable<jwt.SignOptions['expiresIn']>;
  return jwt.sign({ role: user.role, ...(user.customerId ? { customerId: user.customerId } : {}) }, secret, {
    subject: user.id, expiresIn, issuer: 'pet-sos-api', audience: 'pet-sos-app',
  });
}

export function newRefreshToken() {
  const token = crypto.randomBytes(48).toString('base64url');
  return { token, hash: crypto.createHash('sha256').update(token).digest('hex') };
}

export function hashToken(token: string) { return crypto.createHash('sha256').update(token).digest('hex'); }
