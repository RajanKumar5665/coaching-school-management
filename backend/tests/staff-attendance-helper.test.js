import { describe, expect, it } from 'vitest';

import {
  checkInStatus,
  finalStatus,
  haversineMeters,
  integrityFlags,
  localParts,
  toMinutes,
  withinWindow,
  workedMinutes,
} from '../src/modules/staff-attendance/staff-attendance.helper.js';

describe('staff attendance rules (pure)', () => {
  it('measures great-circle distance in metres', () => {
    expect(haversineMeters(28.6139, 77.209, 28.6139, 77.209)).toBe(0);
    // 0.001 degrees of latitude is about 111 m everywhere.
    expect(haversineMeters(28.6139, 77.209, 28.6149, 77.209)).toBe(111);
    // Delhi to Mumbai is roughly 1,150 km.
    const d = haversineMeters(28.6139, 77.209, 19.076, 72.8777);
    expect(d).toBeGreaterThan(1_140_000);
    expect(d).toBeLessThan(1_160_000);
  });

  it('reads the local date and time in the institute timezone', () => {
    // 2026-12-06T20:00Z is 01:30 on 7 December in India.
    expect(localParts(new Date('2026-12-06T20:00:00Z'), 'Asia/Kolkata')).toEqual({ date: '2026-12-07', minutes: 90 });
    expect(localParts(new Date('2026-12-06T23:59:00Z'), 'UTC')).toEqual({ date: '2026-12-06', minutes: 1439 });
    expect(localParts(new Date('2026-12-07T00:00:00Z'), 'UTC')).toEqual({ date: '2026-12-07', minutes: 0 });
  });

  it('applies the check-in window inclusively', () => {
    expect(toMinutes('09:30')).toBe(570);
    expect(withinWindow(toMinutes('08:00'), '08:00', '10:00')).toBe(true);
    expect(withinWindow(toMinutes('10:00'), '08:00', '10:00')).toBe(true);
    expect(withinWindow(toMinutes('07:59'), '08:00', '10:00')).toBe(false);
    expect(withinWindow(toMinutes('10:01'), '08:00', '10:00')).toBe(false);
  });

  it('marks late arrivals only after the grace period', () => {
    const rules = { workingStartTime: '09:00', lateThresholdMinutes: 15 };
    expect(checkInStatus(toMinutes('09:15'), rules)).toBe('PRESENT');
    expect(checkInStatus(toMinutes('09:16'), rules)).toBe('LATE');
  });

  it('computes worked minutes on the server, minus the break, never negative', () => {
    const a = new Date('2026-12-07T03:30:00Z');
    expect(workedMinutes(a, new Date('2026-12-07T11:30:59Z'), 30)).toBe(450);
    expect(workedMinutes(a, new Date('2026-12-07T03:40:00Z'), 30)).toBe(0);
    expect(workedMinutes(a, new Date('2026-12-09T03:30:00Z'), 0)).toBe(1440);
  });

  it('downgrades short days to half days and keeps the check-in status otherwise', () => {
    expect(finalStatus('PRESENT', 239, 240)).toBe('HALF_DAY');
    expect(finalStatus('LATE', 240, 240)).toBe('LATE');
    expect(finalStatus('PRESENT', 480, 240)).toBe('PRESENT');
  });

  it('flags suspicious signals without rejecting', () => {
    const now = new Date('2026-12-07T04:00:00Z');
    const base = { maxAccuracyM: 50, radiusM: 100, now };
    expect(integrityFlags({ ...base, accuracyM: 10, distanceM: 20, mockLocation: false, capturedAt: now })).toEqual([]);
    expect(
      integrityFlags({
        ...base,
        accuracyM: 45,
        distanceM: 95,
        mockLocation: true,
        capturedAt: new Date(now.getTime() - 5 * 60_000),
      }),
    ).toEqual(['CLIENT_REPORTED_MOCK_LOCATION', 'ACCURACY_NEAR_LIMIT', 'NEAR_GEOFENCE_EDGE', 'CLIENT_CLOCK_SKEW']);
  });
});
