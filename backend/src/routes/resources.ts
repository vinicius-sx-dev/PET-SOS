import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { HttpError } from '../lib/errors.js';
import { authenticate, allowRoles } from '../middleware/auth.js';

export const resourceRouter = Router();
resourceRouter.use(authenticate);

resourceRouter.get('/services', async (_req, res) => res.json(await prisma.service.findMany({ where: { active: true }, orderBy: { code: 'asc' } })));
resourceRouter.post('/services', allowRoles('OWNER', 'ADMIN'), async (req, res) => {
  const data = z.object({ code: z.enum(['BATH', 'GROOM', 'BATH_GROOM']), name: z.string().trim().min(2).max(80), priceCents: z.number().int().nonnegative(), durationMinutes: z.number().int().positive() }).parse(req.body);
  res.status(201).json(await prisma.service.create({ data }));
});
resourceRouter.patch('/services/:id', allowRoles('OWNER', 'ADMIN'), async (req, res) => {
  const body = z.object({ priceCents: z.number().int().nonnegative(), durationMinutes: z.number().int().positive(), active: z.boolean().optional() }).parse(req.body);
  res.json(await prisma.service.update({ where: { id: String(req.params.id) }, data: { priceCents: body.priceCents, durationMinutes: body.durationMinutes, ...(body.active === undefined ? {} : { active: body.active }) } }));
});

resourceRouter.get('/customers', allowRoles('OWNER', 'ADMIN'), async (req, res) => {
  const q = z.string().trim().max(100).optional().parse(req.query.q);
  res.json(await prisma.customer.findMany({ where: { active: true, ...(q ? { OR: [{ name: { contains: q, mode: 'insensitive' } }, { phone: { contains: q } }] } : {}) }, include: { pets: { where: { active: true } } }, orderBy: { name: 'asc' }, take: 100 }));
});
resourceRouter.post('/customers', allowRoles('OWNER', 'ADMIN'), async (req, res) => {
  const data = z.object({ name: z.string().trim().min(2).max(120), phone: z.string().trim().min(8).max(30), email: z.email().optional(), notes: z.string().max(1000).optional() }).parse(req.body);
  res.status(201).json(await prisma.customer.create({ data }));
});
resourceRouter.get('/pets', async (req, res) => {
  const customerId = req.user!.role === 'CUSTOMER' ? req.user!.customerId : z.uuid().parse(req.query.customerId);
  if (!customerId) throw new HttpError(404, 'NOT_FOUND', 'Cadastro de cliente não encontrado.');
  res.json(await prisma.pet.findMany({ where: { customerId, active: true }, orderBy: { name: 'asc' } }));
});
resourceRouter.post('/pets', async (req, res) => {
  const data = z.object({ customerId: z.uuid().optional(), name: z.string().trim().min(1).max(80), species: z.string().trim().min(1).max(40), breed: z.string().max(80).optional(), size: z.enum(['SMALL', 'MEDIUM', 'LARGE']), notes: z.string().max(1000).optional() }).parse(req.body);
  const customerId = req.user!.role === 'CUSTOMER' ? req.user!.customerId : data.customerId;
  if (!customerId) throw new HttpError(422, 'CUSTOMER_REQUIRED', 'Selecione um cliente.');
  res.status(201).json(await prisma.pet.create({ data: { ...data, customerId } }));
});
resourceRouter.patch('/pets/:id', async (req, res) => {
  const data = z.object({ name: z.string().trim().min(1).max(80).optional(), species: z.string().trim().min(1).max(40).optional(), breed: z.string().max(80).nullable().optional(), size: z.enum(['SMALL', 'MEDIUM', 'LARGE']).optional(), notes: z.string().max(1000).nullable().optional() }).parse(req.body);
  const pet = await prisma.pet.findUnique({ where: { id: String(req.params.id) } });
  if (!pet || (req.user!.role === 'CUSTOMER' && pet.customerId !== req.user!.customerId)) throw new HttpError(404, 'NOT_FOUND', 'Pet não encontrado.');
  res.json(await prisma.pet.update({ where: { id: pet.id }, data }));
});

resourceRouter.get('/settings', allowRoles('OWNER', 'ADMIN'), async (_req, res) => res.json(await prisma.shopSettings.findUnique({ where: { id: 1 }, include: { hours: true, stations: true } })));
resourceRouter.put('/settings', allowRoles('OWNER', 'ADMIN'), async (req, res) => {
  const data = z.object({ timezone: z.string().min(3), slotMinutes: z.number().int().min(5).max(60), minAdvanceMinutes: z.number().int().min(0), maxAdvanceDays: z.number().int().min(1).max(365), hours: z.array(z.object({ weekday: z.number().int().min(0).max(6), startMinute: z.number().int().min(0).max(1439), endMinute: z.number().int().min(1).max(1440) })).max(14), stations: z.array(z.object({ id: z.uuid().optional(), name: z.string().min(1).max(60), active: z.boolean() })).min(1).max(20) }).parse(req.body);
  if (data.hours.some(x => x.startMinute >= x.endMinute)) throw new HttpError(422, 'INVALID_HOURS', 'O início do expediente deve ser anterior ao fim.');
  const sortedHours = [...data.hours].sort((a, b) => a.weekday - b.weekday || a.startMinute - b.startMinute);
  if (sortedHours.some((hour, index) => index > 0 && hour.weekday === sortedHours[index - 1]!.weekday && hour.startMinute < sortedHours[index - 1]!.endMinute)) throw new HttpError(422, 'OVERLAPPING_HOURS', 'Os períodos de expediente não podem se sobrepor.');
  try { new Intl.DateTimeFormat('pt-BR', { timeZone: data.timezone }); }
  catch { throw new HttpError(422, 'INVALID_TIMEZONE', 'Informe um fuso horário IANA válido.'); }
  const result = await prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM shop_settings WHERE id = 1 FOR UPDATE`;
    const activeStations = await tx.station.findMany({ where: { settingsId: 1, active: true } });
    const activeStationIds = new Set(activeStations.map(s => s.id));
    for (const station of data.stations) if (station.id && station.active) activeStationIds.add(station.id);
    for (const station of data.stations) if (station.id && !station.active) activeStationIds.delete(station.id);
    const futureAppointments = await tx.appointment.findMany({ where: { startsAt: { gt: new Date() }, cancelledAt: null, completedAt: null }, select: { id: true, startsAt: true, endsAt: true, stationId: true } });
    const conflicts = futureAppointments.filter(a => {
      if (!activeStationIds.has(a.stationId)) return true;
      const formatter = new Intl.DateTimeFormat('en-CA', { timeZone: data.timezone, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
      const startParts = Object.fromEntries(formatter.formatToParts(a.startsAt).map(p => [p.type, p.value]));
      const endParts = Object.fromEntries(formatter.formatToParts(a.endsAt).map(p => [p.type, p.value]));
      const week = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 } as const;
      const weekday = week[startParts.weekday as keyof typeof week];
      if (weekday === undefined || endParts.weekday !== startParts.weekday) return true;
      const start = Number(startParts.hour) * 60 + Number(startParts.minute);
      const end = Number(endParts.hour) * 60 + Number(endParts.minute);
      return !data.hours.some(h => h.weekday === weekday && h.startMinute <= start && h.endMinute >= end);
    });
    if (conflicts.length) throw new HttpError(409, 'SETTINGS_CONFLICT', `${conflicts.length} atendimento(s) futuro(s) seriam afetados. Resolva-os antes de salvar.`);
    await tx.shopSettings.upsert({ where: { id: 1 }, create: { id: 1, timezone: data.timezone, slotMinutes: data.slotMinutes, minAdvanceMinutes: data.minAdvanceMinutes, maxAdvanceDays: data.maxAdvanceDays }, update: { timezone: data.timezone, slotMinutes: data.slotMinutes, minAdvanceMinutes: data.minAdvanceMinutes, maxAdvanceDays: data.maxAdvanceDays } });
    await tx.workingHour.deleteMany({ where: { settingsId: 1 } });
    await tx.workingHour.createMany({ data: data.hours.map(x => ({ settingsId: 1, ...x })) });
    for (const station of data.stations) {
      if (station.id) await tx.station.update({ where: { id: station.id }, data: { name: station.name, active: station.active } });
      else await tx.station.create({ data: { settingsId: 1, name: station.name, active: station.active } });
    }
    return tx.shopSettings.findUnique({ where: { id: 1 }, include: { hours: true, stations: true } });
  });
  res.json(result);
});
