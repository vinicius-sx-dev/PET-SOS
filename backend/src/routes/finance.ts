import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { HttpError } from '../lib/errors.js';
import { authenticate, allowRoles } from '../middleware/auth.js';

export const financeRouter = Router();
financeRouter.use(authenticate, allowRoles('OWNER', 'ADMIN'));

financeRouter.get('/receivables', async (req, res) => {
  const rows = await prisma.receivable.findMany({ include: { customer: true, appointment: { include: { pet: true, service: true } }, allocations: { include: { payment: true } } }, orderBy: { dueAt: 'asc' }, take: 500 });
  const now = new Date();
  res.json(rows.map(row => {
    const paid = row.allocations.reduce((sum, item) => sum + (item.payment.reversedAt ? 0 : item.amountCents), 0);
    const balanceCents = row.amountCents - paid;
    return { id: row.id, customer: row.customer, appointment: row.appointment, amountCents: row.amountCents, paidCents: paid, balanceCents, dueAt: row.dueAt, status: balanceCents === 0 ? 'PAID' : paid > 0 ? 'PARTIAL' : row.dueAt && row.dueAt < now ? 'OVERDUE' : 'OPEN' };
  }));
});

financeRouter.post('/payments', async (req, res) => {
  const input = z.object({ idempotencyKey: z.string().trim().min(8).max(128), method: z.enum(['PIX', 'CASH', 'DEBIT_CARD', 'CREDIT_CARD', 'OTHER']), effectiveAt: z.iso.datetime().optional(), allocations: z.array(z.object({ receivableId: z.uuid(), amountCents: z.number().int().positive() })).min(1).max(100) }).parse(req.body);
  const amountCents = input.allocations.reduce((sum, x) => sum + x.amountCents, 0);
  if (new Set(input.allocations.map(x => x.receivableId)).size !== input.allocations.length) throw new HttpError(422, 'DUPLICATE_ALLOCATION', 'Cada cobrança deve aparecer uma única vez no pagamento.');
  const payment = await prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM shop_settings WHERE id = 1 FOR UPDATE`;
    const old = await tx.payment.findUnique({ where: { createdBy_idempotencyKey: { createdBy: req.user!.id, idempotencyKey: input.idempotencyKey } }, include: { allocations: true, cashMovement: true } });
    if (old) {
      const oldAllocations = old.allocations.map(x => `${x.receivableId}:${x.amountCents}`).sort().join('|');
      const newAllocations = input.allocations.map(x => `${x.receivableId}:${x.amountCents}`).sort().join('|');
      if (old.amountCents !== amountCents || old.method !== input.method || oldAllocations !== newAllocations || old.effectiveAt.toISOString() !== (input.effectiveAt ? new Date(input.effectiveAt) : old.effectiveAt).toISOString()) throw new HttpError(409, 'IDEMPOTENCY_KEY_REUSED', 'A chave de pagamento já foi usada com outros dados.');
      return old;
    }
    const ids = [...new Set(input.allocations.map(x => x.receivableId))];
    const receivables = await tx.receivable.findMany({ where: { id: { in: ids } }, include: { allocations: { include: { payment: true } } } });
    if (receivables.length !== ids.length) throw new HttpError(404, 'RECEIVABLE_NOT_FOUND', 'Uma cobrança não foi encontrada.');
    for (const allocation of input.allocations) {
      const receivable = receivables.find(x => x.id === allocation.receivableId)!;
      const paid = receivable.allocations.reduce((sum, x) => sum + (x.payment.reversedAt ? 0 : x.amountCents), 0);
      if (allocation.amountCents > receivable.amountCents - paid) throw new HttpError(409, 'PAYMENT_EXCEEDS_BALANCE', 'O valor excede o saldo da cobrança.');
    }
    const effectiveAt = input.effectiveAt ? new Date(input.effectiveAt) : new Date();
    const created = await tx.payment.create({ data: { amountCents, method: input.method, effectiveAt, createdBy: req.user!.id, idempotencyKey: input.idempotencyKey, allocations: { create: input.allocations } }, include: { allocations: true } });
    await tx.cashMovement.create({ data: { direction: 'IN', amountCents, effectiveAt, createdBy: req.user!.id, paymentId: created.id } });
    return created;
  }, { isolationLevel: 'Serializable', timeout: 15000 });
  res.status(201).json(payment);
});

financeRouter.post('/payments/:id/reverse', async (req, res) => {
  const { reason } = z.object({ reason: z.string().trim().min(3).max(500) }).parse(req.body);
  const payment = await prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM shop_settings WHERE id = 1 FOR UPDATE`;
    const current = await tx.payment.findUnique({ where: { id: req.params.id }, include: { cashMovement: true } });
    if (!current) throw new HttpError(404, 'NOT_FOUND', 'Pagamento não encontrado.');
    if (current.reversedAt) return current;
    const updated = await tx.payment.update({ where: { id: current.id }, data: { reversedAt: new Date(), reversalReason: reason } });
    await tx.cashMovement.create({ data: { direction: 'OUT', amountCents: current.amountCents, effectiveAt: new Date(), createdBy: req.user!.id, reason: `Estorno do pagamento ${current.id}: ${reason}` } });
    return updated;
  }, { isolationLevel: 'Serializable' });
  res.json(payment);
});

financeRouter.get('/payables', async (_req, res) => {
  const rows = await prisma.payable.findMany({ where: { cancelledAt: null }, include: { settlements: true }, orderBy: { dueAt: 'asc' }, take: 500 });
  const now = new Date();
  res.json(rows.map(row => {
    const paidCents = row.settlements.reduce((sum, x) => sum + x.amountCents, 0);
    const balanceCents = row.amountCents - paidCents;
    return { ...row, paidCents, balanceCents, status: balanceCents === 0 ? 'PAID' : paidCents > 0 ? 'PARTIAL' : row.dueAt && row.dueAt < now ? 'OVERDUE' : 'OPEN' };
  }));
});
financeRouter.post('/payables', async (req, res) => {
  const data = z.object({ description: z.string().trim().min(2).max(200), supplier: z.string().max(150).optional(), category: z.enum(['RENT', 'WATER', 'ENERGY', 'SUPPLIES', 'MAINTENANCE', 'PAYROLL', 'OTHER']), amountCents: z.number().int().positive(), dueAt: z.iso.datetime().optional() }).parse(req.body);
  res.status(201).json(await prisma.payable.create({ data: { ...data, createdBy: req.user!.id, ...(data.dueAt ? { dueAt: new Date(data.dueAt) } : {}) } }));
});
financeRouter.post('/payables/:id/settle', async (req, res) => {
  const key = req.header('idempotency-key');
  if (!key || key.length > 128) throw new HttpError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Informe uma chave Idempotency-Key válida.');
  const data = z.object({ amountCents: z.number().int().positive(), method: z.enum(['PIX', 'CASH', 'DEBIT_CARD', 'CREDIT_CARD', 'OTHER']), effectiveAt: z.iso.datetime().optional() }).parse(req.body);
  const result = await prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM shop_settings WHERE id = 1 FOR UPDATE`;
    const existing = await tx.payableSettlement.findUnique({ where: { createdBy_idempotencyKey: { createdBy: req.user!.id, idempotencyKey: key } }, include: { cashMovement: true } });
    if (existing) {
      if (existing.amountCents !== data.amountCents || existing.method !== data.method || (data.effectiveAt && existing.effectiveAt.toISOString() !== new Date(data.effectiveAt).toISOString())) throw new HttpError(409, 'IDEMPOTENCY_KEY_REUSED', 'A chave já foi usada com outros dados.');
      return { settlement: existing, cash: existing.cashMovement };
    }
    const payable = await tx.payable.findUnique({ where: { id: req.params.id }, include: { settlements: true } });
    if (!payable || payable.cancelledAt) throw new HttpError(404, 'NOT_FOUND', 'Conta a pagar não encontrada.');
    const paid = payable.settlements.reduce((sum, x) => sum + x.amountCents, 0);
    if (data.amountCents > payable.amountCents - paid) throw new HttpError(409, 'SETTLEMENT_EXCEEDS_BALANCE', 'O valor excede o saldo da conta.');
    const effectiveAt = data.effectiveAt ? new Date(data.effectiveAt) : new Date();
    const settlement = await tx.payableSettlement.create({ data: { payableId: payable.id, amountCents: data.amountCents, method: data.method, effectiveAt, createdBy: req.user!.id, idempotencyKey: key } });
    const cash = await tx.cashMovement.create({ data: { direction: 'OUT', amountCents: settlement.amountCents, effectiveAt, createdBy: req.user!.id, settlementId: settlement.id } });
    return { settlement, cash };
  }, { isolationLevel: 'Serializable' });
  res.status(201).json(result);
});

financeRouter.get('/cash/movements', async (req, res) => {
  const from = req.query.from ? new Date(z.iso.datetime().parse(req.query.from)) : new Date(Date.now() - 30 * 86400000);
  const to = req.query.to ? new Date(z.iso.datetime().parse(req.query.to)) : new Date();
  const rows = await prisma.cashMovement.findMany({ where: { effectiveAt: { gte: from, lte: to } }, orderBy: { effectiveAt: 'desc' }, take: 1000 });
  res.json(rows);
});
financeRouter.post('/cash/adjustments', async (req, res) => {
  const key = req.header('idempotency-key');
  if (!key || key.length > 128) throw new HttpError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Informe uma chave Idempotency-Key válida.');
  const data = z.object({ direction: z.enum(['IN', 'OUT']), amountCents: z.number().int().positive(), effectiveAt: z.iso.datetime().optional(), reason: z.string().trim().min(3).max(500) }).parse(req.body);
  const movement = await prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM shop_settings WHERE id = 1 FOR UPDATE`;
    const old = await tx.cashMovement.findUnique({ where: { createdBy_idempotencyKey: { createdBy: req.user!.id, idempotencyKey: key } } });
    if (old) {
      if (old.direction !== data.direction || old.amountCents !== data.amountCents || old.reason !== data.reason || (data.effectiveAt && old.effectiveAt.toISOString() !== new Date(data.effectiveAt).toISOString())) throw new HttpError(409, 'IDEMPOTENCY_KEY_REUSED', 'A chave já foi usada com outros dados.');
      return old;
    }
    return tx.cashMovement.create({ data: { direction: data.direction, amountCents: data.amountCents, effectiveAt: data.effectiveAt ? new Date(data.effectiveAt) : new Date(), reason: data.reason, createdBy: req.user!.id, idempotencyKey: key } });
  }, { isolationLevel: 'Serializable' });
  res.status(201).json(movement);
});

financeRouter.get('/dashboard', async (_req, res) => {
  const [cash, receivables, payables] = await Promise.all([
    prisma.cashMovement.findMany(),
    prisma.receivable.findMany({ include: { allocations: { include: { payment: true } } } }),
    prisma.payable.findMany({ where: { cancelledAt: null }, include: { settlements: true } }),
  ]);
  const cashCents = cash.reduce((sum, x) => sum + (x.direction === 'OUT' ? -x.amountCents : x.direction === 'IN' ? x.amountCents : x.amountCents), 0);
  const dueCents = receivables.reduce((sum, x) => sum + x.amountCents - x.allocations.reduce((part, y) => part + (y.payment.reversedAt ? 0 : y.amountCents), 0), 0);
  const payableCents = payables.reduce((sum, x) => sum + x.amountCents - x.settlements.reduce((part, y) => part + y.amountCents, 0), 0);
  res.json({ cashCents, receivableBalanceCents: dueCents, payableBalanceCents: payableCents, cashFlow30DaysCents: cash.filter(x => x.effectiveAt >= new Date(Date.now() - 30 * 86400000)).reduce((sum, x) => sum + (x.direction === 'OUT' ? -x.amountCents : x.amountCents), 0) });
});
