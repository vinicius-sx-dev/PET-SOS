import crypto from 'node:crypto';
import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { HttpError } from '../lib/errors.js';
import { issueAccessToken, newRefreshToken, hashToken } from '../lib/tokens.js';
import { authenticate } from '../middleware/auth.js';

export const authRouter = Router();
const credentials = z.object({ email: z.email().transform(v => v.trim().toLowerCase()), password: z.string().min(10).max(128) });
const sessionDays = Number(process.env.REFRESH_TOKEN_TTL_DAYS ?? 30);

authRouter.post('/register', async (req, res) => {
  const input = credentials.extend({ name: z.string().trim().min(2).max(120), phone: z.string().trim().min(8).max(30) }).parse(req.body);
  const passwordHash = await bcrypt.hash(input.password, 12);
  const user = await prisma.user.create({ data: { email: input.email, passwordHash, role: 'CUSTOMER', customer: { create: { name: input.name, phone: input.phone } } }, include: { customer: true } });
  const refresh = newRefreshToken();
  await prisma.refreshSession.create({ data: { userId: user.id, tokenHash: refresh.hash, familyId: crypto.randomUUID(), expiresAt: new Date(Date.now() + sessionDays * 86400000) } });
  res.status(201).json({ accessToken: issueAccessToken({ id: user.id, role: user.role, customerId: user.customer!.id }), refreshToken: refresh.token, user: { id: user.id, email: user.email, role: user.role } });
});

authRouter.post('/login', async (req, res) => {
  const input = credentials.parse(req.body);
  const user = await prisma.user.findUnique({ where: { email: input.email }, include: { customer: true } });
  if (!user?.active || !(await bcrypt.compare(input.password, user.passwordHash))) throw new HttpError(401, 'INVALID_CREDENTIALS', 'E-mail ou senha inválidos.');
  const refresh = newRefreshToken();
  await prisma.refreshSession.create({ data: { userId: user.id, tokenHash: refresh.hash, familyId: crypto.randomUUID(), expiresAt: new Date(Date.now() + sessionDays * 86400000) } });
  res.json({ accessToken: issueAccessToken({ id: user.id, role: user.role, ...(user.customer ? { customerId: user.customer.id } : {}) }), refreshToken: refresh.token, user: { id: user.id, email: user.email, role: user.role } });
});

authRouter.post('/refresh', async (req, res) => {
  const token = z.string().min(40).parse(req.body.refreshToken);
  const hash = hashToken(token);
  const result = await prisma.$transaction(async tx => {
    const session = await tx.refreshSession.findUnique({ where: { tokenHash: hash }, include: { user: { include: { customer: true } } } });
    if (!session || session.revokedAt || session.expiresAt <= new Date() || !session.user.active) {
      if (session) await tx.refreshSession.updateMany({ where: { familyId: session.familyId, revokedAt: null }, data: { revokedAt: new Date() } });
      throw new HttpError(401, 'INVALID_REFRESH_TOKEN', 'Sessão inválida. Entre novamente.');
    }
    const next = newRefreshToken();
    await tx.refreshSession.update({ where: { id: session.id }, data: { revokedAt: new Date() } });
    await tx.refreshSession.create({ data: { userId: session.userId, familyId: session.familyId, tokenHash: next.hash, expiresAt: new Date(Date.now() + sessionDays * 86400000) } });
    const user = session.user;
    return { next, accessToken: issueAccessToken({ id: user.id, role: user.role, ...(user.customer ? { customerId: user.customer.id } : {}) }), user: { id: user.id, email: user.email, role: user.role } };
  });
  res.json({ accessToken: result.accessToken, refreshToken: result.next.token, user: result.user });
});

authRouter.post('/logout', authenticate, async (req, res) => {
  const token = z.string().min(40).parse(req.body.refreshToken);
  await prisma.refreshSession.updateMany({ where: { userId: req.user!.id, tokenHash: hashToken(token), revokedAt: null }, data: { revokedAt: new Date() } });
  res.status(204).end();
});

authRouter.get('/me', authenticate, async (req, res) => {
  const user = await prisma.user.findUnique({ where: { id: req.user!.id }, include: { customer: { include: { pets: { where: { active: true } } } } } });
  if (!user) throw new HttpError(404, 'NOT_FOUND', 'Conta não encontrada.');
  res.json({ id: user.id, email: user.email, role: user.role, customer: user.customer });
});
