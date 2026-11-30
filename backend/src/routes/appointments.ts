import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { HttpError } from '../lib/errors.js';
import { authenticate, allowRoles } from '../middleware/auth.js';
import { findAvailableSlot } from '../lib/schedule.js';

export const appointmentRouter = Router();
appointmentRouter.use(authenticate);
const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

appointmentRouter.get('/availability', async (req, res) => {
  const input = z.object({ serviceId: z.uuid(), date: dateSchema }).parse(req.query);
  const service = await prisma.service.findFirst({ where: { id: input.serviceId, active: true } });
  if (!service) throw new HttpError(404, 'SERVICE_NOT_FOUND', 'Serviço não encontrado.');
  const slots = await prisma.$transaction(tx => findAvailableSlot(tx, { date: input.date, durationMinutes: service.durationMinutes, customerBooking: req.user!.role === 'CUSTOMER' }));
  res.json({ date: input.date, durationMinutes: service.durationMinutes, slots: slots.map(s => ({ startsAt: s.startsAt.toISOString(), endsAt: s.endsAt.toISOString() })) });
});

appointmentRouter.get('/appointments', async (req, res) => {
  const from = req.query.from ? new Date(z.iso.datetime().parse(req.query.from)) : new Date(Date.now() - 30 * 86400000);
  const to = req.query.to ? new Date(z.iso.datetime().parse(req.query.to)) : new Date(Date.now() + 60 * 86400000);
  const rows = await prisma.appointment.findMany({ where: { startsAt: { gte: from, lt: to }, ...(req.user!.role === 'CUSTOMER' ? { customerId: req.user!.customerId } : {}) }, include: { customer: true, pet: true, service: true, history: { orderBy: { createdAt: 'desc' }, take: 1 } }, orderBy: { startsAt: 'asc' }, take: 300 });
  const now = new Date();
  res.json(rows.map(a => ({ ...a, status: a.cancelledAt ? null : a.completedAt ? 'COMPLETED' : a.startsAt <= now ? 'PENDING' : 'SCHEDULED' })));
});

appointmentRouter.post('/appointments', async (req, res) => {
  const key = req.header('idempotency-key');
  if (!key || key.length > 128) throw new HttpError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Informe uma chave Idempotency-Key válida.');
  const body = z.object({ petId: z.uuid(), serviceId: z.uuid(), startsAt: z.iso.datetime(), customerId: z.uuid().optional() }).parse(req.body);
  const actor = req.user!;
  const customerId = actor.role === 'CUSTOMER' ? actor.customerId : body.customerId;
  if (!customerId) throw new HttpError(422, 'CUSTOMER_REQUIRED', 'Selecione o cliente do atendimento.');
  const payloadHash = crypto.createHash('sha256').update(JSON.stringify({ ...body, customerId })).digest('hex');
  const appointment = await prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM shop_settings WHERE id = 1 FOR UPDATE`;
    const previous = await tx.idempotencyRecord.findUnique({ where: { actorId_operation_key: { actorId: actor.id, operation: 'appointment.create', key } } });
    if (previous) {
      if (previous.payloadHash !== payloadHash) throw new HttpError(409, 'IDEMPOTENCY_KEY_REUSED', 'A chave já foi usada com outros dados.');
      return tx.appointment.findUniqueOrThrow({ where: { id: previous.resourceId }, include: { pet: true, service: true } });
    }
    const pet = await tx.pet.findFirst({ where: { id: body.petId, customerId, active: true } });
    const service = await tx.service.findFirst({ where: { id: body.serviceId, active: true } });
    if (!pet || !service) throw new HttpError(404, 'RESOURCE_NOT_FOUND', 'Pet ou serviço não encontrado.');
    const start = new Date(body.startsAt);
    const timezone = (await tx.shopSettings.findUnique({ where: { id: 1 } }))?.timezone ?? 'America/Sao_Paulo';
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(start);
    const values = Object.fromEntries(parts.map(p => [p.type, p.value]));
    const date = `${values.year}-${values.month}-${values.day}`;
    const slots = await findAvailableSlot(tx, { date, durationMinutes: service.durationMinutes, customerBooking: actor.role === 'CUSTOMER' });
    const slot = slots.find(s => s.startsAt.getTime() === start.getTime());
    if (!slot) throw new HttpError(409, 'SLOT_UNAVAILABLE', 'Esse horário não está mais disponível. Atualize a lista de horários.');
    const created = await tx.appointment.create({ data: { customerId, petId: pet.id, serviceId: service.id, stationId: slot.stationId, startsAt: slot.startsAt, endsAt: slot.endsAt, durationSnapshot: service.durationMinutes, priceSnapshotCents: service.priceCents, source: actor.role === 'CUSTOMER' ? 'CUSTOMER' : 'ADMIN', history: { create: { actorId: actor.id, event: 'CREATED', after: { startsAt: slot.startsAt.toISOString(), endsAt: slot.endsAt.toISOString() } } } }, include: { pet: true, service: true } });
    await tx.idempotencyRecord.create({ data: { actorId: actor.id, operation: 'appointment.create', key, payloadHash, resourceId: created.id } });
    return created;
  }, { isolationLevel: 'Serializable', timeout: 15000 });
  res.status(201).json(appointment);
});

appointmentRouter.post('/appointments/:id/cancel', async (req, res) => {
  const { reason } = z.object({ reason: z.string().trim().min(3).max(500) }).parse(req.body);
  const updated = await prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM shop_settings WHERE id = 1 FOR UPDATE`;
    const current = await tx.appointment.findUnique({ where: { id: String(req.params.id) } });
    if (!current || (req.user!.role === 'CUSTOMER' && current.customerId !== req.user!.customerId)) throw new HttpError(404, 'NOT_FOUND', 'Atendimento não encontrado.');
    if (current.completedAt) throw new HttpError(409, 'APPOINTMENT_COMPLETED', 'Atendimento concluído não pode ser cancelado.');
    if (current.cancelledAt) return current;
    const next = await tx.appointment.update({ where: { id: current.id }, data: { cancelledAt: new Date(), cancelledBy: req.user!.id, cancellationReason: reason } });
    await tx.appointmentHistory.create({ data: { appointmentId: current.id, actorId: req.user!.id, event: 'CANCELLED', before: { startsAt: current.startsAt.toISOString() }, reason } });
    return next;
  }, { isolationLevel: 'Serializable' });
  res.json(updated);
});

appointmentRouter.post('/appointments/:id/reschedule', async (req, res) => {
  const { startsAt, reason } = z.object({ startsAt: z.iso.datetime(), reason: z.string().trim().min(3).max(500) }).parse(req.body);
  const updated = await prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM shop_settings WHERE id = 1 FOR UPDATE`;
    const current = await tx.appointment.findUnique({ where: { id: req.params.id } });
    if (!current || (req.user!.role === 'CUSTOMER' && current.customerId !== req.user!.customerId)) throw new HttpError(404, 'NOT_FOUND', 'Atendimento não encontrado.');
    if (current.completedAt || current.cancelledAt) throw new HttpError(409, 'APPOINTMENT_CLOSED', 'Este atendimento não pode ser remarcado.');
    const start = new Date(startsAt);
    const timezone = (await tx.shopSettings.findUnique({ where: { id: 1 } }))?.timezone ?? 'America/Sao_Paulo';
    const date = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(start);
    const slots = await findAvailableSlot(tx, { date, durationMinutes: current.durationSnapshot, customerBooking: req.user!.role === 'CUSTOMER', excludeAppointmentId: current.id });
    const slot = slots.find(s => s.startsAt.getTime() === start.getTime());
    if (!slot) throw new HttpError(409, 'SLOT_UNAVAILABLE', 'Esse horário não está disponível.');
    const changed = await tx.appointment.update({ where: { id: current.id }, data: { stationId: slot.stationId, startsAt: slot.startsAt, endsAt: slot.endsAt }, include: { pet: true, service: true } });
    await tx.appointmentHistory.create({ data: { appointmentId: current.id, actorId: req.user!.id, event: 'RESCHEDULED', before: { startsAt: current.startsAt.toISOString() }, after: { startsAt: slot.startsAt.toISOString() }, reason } });
    return changed;
  }, { isolationLevel: 'Serializable' });
  res.json(updated);
});

appointmentRouter.post('/appointments/:id/complete', allowRoles('OWNER', 'ADMIN'), async (req, res) => {
  const data = z.object({ mode: z.enum(['PAY_LATER', 'COLLECTED']), method: z.enum(['PIX', 'CASH', 'DEBIT_CARD', 'CREDIT_CARD', 'OTHER']).optional(), effectiveAt: z.iso.datetime().optional() }).parse(req.body);
  if (data.mode === 'COLLECTED' && !data.method) throw new HttpError(422, 'PAYMENT_METHOD_REQUIRED', 'Informe como o pagamento foi recebido.');
  const key = req.header('idempotency-key');
  if (!key || key.length > 128) throw new HttpError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Informe uma chave Idempotency-Key válida.');
  const payloadHash = crypto.createHash('sha256').update(JSON.stringify(data)).digest('hex');
  const response = await prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM shop_settings WHERE id = 1 FOR UPDATE`;
    const previous = await tx.idempotencyRecord.findUnique({ where: { actorId_operation_key: { actorId: req.user!.id, operation: 'appointment.complete', key } } });
    if (previous) {
      if (previous.payloadHash !== payloadHash) throw new HttpError(409, 'IDEMPOTENCY_KEY_REUSED', 'A chave já foi usada com outros dados.');
      const priorAppointment = await tx.appointment.findUniqueOrThrow({ where: { id: previous.resourceId } });
      return { appointment: priorAppointment, receivable: await tx.receivable.findUnique({ where: { appointmentId: priorAppointment.id } }) };
    }
    const appointment = await tx.appointment.findUnique({ where: { id: String(req.params.id) } });
    if (!appointment) throw new HttpError(404, 'NOT_FOUND', 'Atendimento não encontrado.');
    if (appointment.completedAt) throw new HttpError(409, 'APPOINTMENT_ALREADY_COMPLETED', 'O atendimento já foi concluído.');
    if (appointment.cancelledAt) throw new HttpError(409, 'APPOINTMENT_CANCELLED', 'Atendimento cancelado não pode ser concluído.');
    if (appointment.startsAt > new Date()) throw new HttpError(409, 'APPOINTMENT_NOT_STARTED', 'O horário ainda não começou.');
    const completed = await tx.appointment.update({ where: { id: appointment.id }, data: { completedAt: new Date(), completedBy: req.user!.id } });
    const receivable = await tx.receivable.create({ data: { customerId: appointment.customerId, appointmentId: appointment.id, amountCents: appointment.priceSnapshotCents, ...(data.mode === 'COLLECTED' ? { dueAt: data.effectiveAt ? new Date(data.effectiveAt) : new Date() } : {}) } });
    if (data.mode === 'COLLECTED') {
      const payment = await tx.payment.create({ data: { amountCents: receivable.amountCents, method: data.method!, effectiveAt: data.effectiveAt ? new Date(data.effectiveAt) : new Date(), createdBy: req.user!.id, idempotencyKey: `complete:${key}`, allocations: { create: { receivableId: receivable.id, amountCents: receivable.amountCents } } } });
      await tx.cashMovement.create({ data: { direction: 'IN', amountCents: payment.amountCents, effectiveAt: payment.effectiveAt, createdBy: req.user!.id, paymentId: payment.id } });
    }
    await tx.appointmentHistory.create({ data: { appointmentId: appointment.id, actorId: req.user!.id, event: 'COMPLETED', after: { completedAt: completed.completedAt!.toISOString() } } });
    await tx.idempotencyRecord.create({ data: { actorId: req.user!.id, operation: 'appointment.complete', key, payloadHash, resourceId: appointment.id } });
    return { appointment: completed, receivable };
  }, { isolationLevel: 'Serializable', timeout: 15000 });
  res.json(response);
});

appointmentRouter.post('/schedule-blocks', allowRoles('OWNER', 'ADMIN'), async (req, res) => {
  const data = z.object({ startsAt: z.iso.datetime(), endsAt: z.iso.datetime(), type: z.enum(['ABSOLUTE', 'EXCLUSIVE']), stationId: z.uuid().nullable().optional(), expiresAt: z.iso.datetime().nullable().optional(), reason: z.string().trim().min(3).max(300) }).parse(req.body);
  if (new Date(data.startsAt) >= new Date(data.endsAt)) throw new HttpError(422, 'INVALID_INTERVAL', 'O fim deve ser posterior ao início.');
  const block = await prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM shop_settings WHERE id = 1 FOR UPDATE`;
    const conflicting = await tx.appointment.count({ where: { cancelledAt: null, completedAt: null, startsAt: { lt: new Date(data.endsAt) }, endsAt: { gt: new Date(data.startsAt) }, ...(data.stationId ? { stationId: data.stationId } : {}) } });
    if (conflicting) throw new HttpError(409, 'SCHEDULE_CONFLICT', 'Há atendimentos nesse intervalo. Resolva os conflitos antes de criar o bloqueio.');
    return tx.scheduleBlock.create({ data: { type: data.type, startsAt: new Date(data.startsAt), endsAt: new Date(data.endsAt), createdBy: req.user!.id, reason: data.reason, ...(data.stationId === undefined ? {} : { stationId: data.stationId }), ...(data.expiresAt === undefined ? {} : { expiresAt: data.expiresAt ? new Date(data.expiresAt) : null }) } });
  }, { isolationLevel: 'Serializable' });
  res.status(201).json(block);
});
