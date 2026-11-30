import { describe, expect, it } from 'vitest';
import { intervalsOverlap, localToUtc, localDateParts } from '../src/lib/schedule.js';

describe('agenda interval and timezone rules', () => {
  it('treats adjacent reservations as non-overlapping (half-open intervals)', () => {
    expect(intervalsOverlap(new Date('2026-12-01T12:00:00Z'), new Date('2026-12-01T13:00:00Z'), new Date('2026-12-01T13:00:00Z'), new Date('2026-12-01T14:00:00Z'))).toBe(false);
  });

  it('detects a partial overlap', () => {
    expect(intervalsOverlap(new Date('2026-12-01T12:00:00Z'), new Date('2026-12-01T13:00:00Z'), new Date('2026-12-01T12:59:00Z'), new Date('2026-12-01T14:00:00Z'))).toBe(true);
  });

  it('converts local Sao Paulo opening time to a UTC instant', () => {
    expect(localToUtc('2026-12-01', 8 * 60, 'America/Sao_Paulo').toISOString()).toBe('2026-12-01T11:00:00.000Z');
  });

  it('uses the configured timezone to identify the business date', () => {
    expect(localDateParts(new Date('2026-12-01T02:00:00Z'), 'America/Sao_Paulo').date).toBe('2026-11-30');
  });
});
