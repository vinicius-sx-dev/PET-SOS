import type { Prisma } from '../generated/prisma/client.js';

export type Slot = { startsAt: Date; endsAt: Date; stationId: string };
export function intervalsOverlap(aStart: Date, aEnd: Date, bStart: Date, bEnd: Date) {
  return aStart < bEnd && aEnd > bStart;
}

export function localToUtc(date: string, minute: number, timeZone: string): Date {
  const [year, month, day] = date.split('-').map(Number);
  const hour = Math.floor(minute / 60), min = minute % 60;
  const target = Date.UTC(year!, month! - 1, day!, hour, min);
  let candidate = target;
  for (let i = 0; i < 3; i++) {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(candidate));
    const values = Object.fromEntries(parts.map(p => [p.type, p.value]));
    const represented = Date.UTC(Number(values.year), Number(values.month) - 1, Number(values.day), Number(values.hour), Number(values.minute));
    candidate += target - represented;
  }
  return new Date(candidate);
}

export function localDateParts(date: Date, timeZone: string) {
  const values = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short' }).formatToParts(date).map(p => [p.type, p.value]));
  const weekdays: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  return { date: `${values.year}-${values.month}-${values.day}`, weekday: weekdays[values.weekday!]! };
}

export async function findAvailableSlot(tx: Prisma.TransactionClient, args: { date: string; durationMinutes: number; customerBooking: boolean; now?: Date; excludeAppointmentId?: string }): Promise<Slot[]> {
  const settings = await tx.shopSettings.findUnique({ where: { id: 1 }, include: { hours: true, stations: { where: { active: true } } } });
  if (!settings) return [];
  const dateInstant = new Date(`${args.date}T12:00:00.000Z`);
  const weekday = localDateParts(dateInstant, settings.timezone).weekday;
  const hours = settings.hours.filter(x => x.weekday === weekday);
  const slots: Slot[] = [];
  const now = args.now ?? new Date();
  const minStart = args.customerBooking ? new Date(now.getTime() + settings.minAdvanceMinutes * 60000) : now;
  const maxStart = args.customerBooking ? new Date(now.getTime() + settings.maxAdvanceDays * 86400000) : new Date(8640000000000000);
  for (const hour of hours) {
    for (let minute = hour.startMinute; minute + args.durationMinutes <= hour.endMinute; minute += settings.slotMinutes) {
      const startsAt = localToUtc(args.date, minute, settings.timezone);
      const endsAt = new Date(startsAt.getTime() + args.durationMinutes * 60000);
      if (startsAt < minStart || startsAt > maxStart) continue;
      for (const station of settings.stations) {
        const [overlaps, blocks] = await Promise.all([
          tx.appointment.count({ where: { stationId: station.id, cancelledAt: null, completedAt: null, ...(args.excludeAppointmentId ? { id: { not: args.excludeAppointmentId } } : {}), startsAt: { lt: endsAt }, endsAt: { gt: startsAt } } }),
          tx.scheduleBlock.count({ where: { type: 'ABSOLUTE', startsAt: { lt: endsAt }, endsAt: { gt: startsAt }, OR: [{ stationId: null }, { stationId: station.id }] } }),
        ]);
        if (overlaps || blocks) continue;
        if (args.customerBooking) {
          const exclusive = await tx.scheduleBlock.count({
            where: {
              type: 'EXCLUSIVE', startsAt: { lt: endsAt }, endsAt: { gt: startsAt },
              OR: [{ stationId: null }, { stationId: station.id }],
              AND: [{ OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] }],
            },
          });
          if (exclusive) continue;
        }
        slots.push({ startsAt, endsAt, stationId: station.id });
      }
    }
  }
  return slots.sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
}
