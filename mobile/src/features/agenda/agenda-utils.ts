export type ServiceCode = 'BATH' | 'GROOM' | 'BATH_GROOM';
export type AppointmentState = 'SCHEDULED' | 'PENDING' | 'COMPLETED';

export function localDateString(value: Date, timeZone: string) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(value).map(part => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export function addLocalDays(date: string, days: number) {
  const [year, month, day] = date.split('-').map(Number);
  const value = new Date(Date.UTC(year!, month! - 1, day! + days));
  return `${value.getUTCFullYear()}-${String(value.getUTCMonth() + 1).padStart(2, '0')}-${String(value.getUTCDate()).padStart(2, '0')}`;
}

export function startOfWeek(date: string) {
  const [year, month, day] = date.split('-').map(Number);
  const value = new Date(Date.UTC(year!, month! - 1, day!));
  const mondayOffset = (value.getUTCDay() + 6) % 7;
  return addLocalDays(date, -mondayOffset);
}

export function localDateTimeToUtc(date: string, time: string, timeZone: string) {
  const [year, month, day] = date.split('-').map(Number);
  const [hour, minute] = time.split(':').map(Number);
  const target = Date.UTC(year!, month! - 1, day!, hour!, minute!);
  let candidate = target;
  for (let attempt = 0; attempt < 3; attempt++) {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
      timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(new Date(candidate)).map(part => [part.type, part.value]));
    const represented = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute));
    candidate += target - represented;
  }
  return new Date(candidate);
}

export function localClock(value: Date, timeZone: string) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(value).map(part => [part.type, part.value]));
  return `${parts.hour}:${parts.minute}`;
}

export function localMinutes(value: Date, timeZone: string) {
  const [hour, minute] = localClock(value, timeZone).split(':').map(Number);
  return hour! * 60 + minute!;
}

export function appointmentState(item: { status: AppointmentState | null; cancelledAt: string | null }) {
  if (item.cancelledAt) return 'CANCELLED';
  return item.status ?? 'SCHEDULED';
}

export function serviceColor(code: ServiceCode) {
  if (code === 'BATH') return { background: '#DDF2FF', border: '#5BA8D7', text: '#174D6A', label: 'Banho' };
  if (code === 'GROOM') return { background: '#EEE6FF', border: '#9875D1', text: '#49326F', label: 'Tosa' };
  return { background: '#FFF0CF', border: '#D59A2A', text: '#6C4A0C', label: 'Banho + tosa' };
}

export function weekdayIndex(date: string) {
  const [year, month, day] = date.split('-').map(Number);
  return new Date(Date.UTC(year!, month! - 1, day!)).getUTCDay();
}

export function formatDayLabel(date: string, timeZone: string, weekday: 'short' | 'long' = 'short') {
  const [year, month, day] = date.split('-').map(Number);
  return new Intl.DateTimeFormat('pt-BR', { timeZone, weekday, day: '2-digit', month: '2-digit' })
    .format(new Date(Date.UTC(year!, month! - 1, day!, 12)));
}
