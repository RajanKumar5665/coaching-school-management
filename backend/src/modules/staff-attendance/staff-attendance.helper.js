/**
 * Pure staff-attendance rules (no I/O), unit-tested in tests/staff-attendance-helper.test.js.
 * Times of day are 'HH:MM' in the institute's timezone; instants are Date objects from the server.
 */

const EARTH_RADIUS_M = 6_371_008.8;
const rad = (deg) => (deg * Math.PI) / 180;

/** Great-circle (Haversine) distance in whole metres. */
export const haversineMeters = (lat1, lng1, lat2, lng2) => {
  const dLat = rad(lat2 - lat1);
  const dLng = rad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(a))));
};

export const toMinutes = (hhmm) => {
  const [h, m] = String(hhmm).split(':').map(Number);
  return h * 60 + m;
};

const formatters = new Map();
const formatterFor = (timeZone) => {
  if (!formatters.has(timeZone)) {
    formatters.set(
      timeZone,
      new Intl.DateTimeFormat('en-CA', {
        timeZone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      }),
    );
  }
  return formatters.get(timeZone);
};

/** { date: 'YYYY-MM-DD', minutes: minutes since local midnight } for an instant in a timezone. */
export const localParts = (instant, timeZone) => {
  const parts = Object.fromEntries(
    formatterFor(timeZone)
      .formatToParts(instant)
      .map((p) => [p.type, p.value]),
  );
  return { date: `${parts.year}-${parts.month}-${parts.day}`, minutes: Number(parts.hour) * 60 + Number(parts.minute) };
};

/** True when the local time of day lies inside [start, end] (inclusive; no overnight windows). */
export const withinWindow = (minutes, start, end) => minutes >= toMinutes(start) && minutes <= toMinutes(end);

/** Status at check-in: LATE when later than working start + late threshold, else PRESENT. */
export const checkInStatus = (minutes, { workingStartTime, lateThresholdMinutes }) =>
  minutes > toMinutes(workingStartTime) + lateThresholdMinutes ? 'LATE' : 'PRESENT';

/** Worked minutes between two instants, minus the institute's break, never negative. */
export const workedMinutes = (checkInAt, checkOutAt, breakDurationMinutes = 0) => {
  const gross = Math.floor((checkOutAt.getTime() - checkInAt.getTime()) / 60_000);
  return Math.min(1440, Math.max(0, gross - breakDurationMinutes));
};

/** Final status after check-out: HALF_DAY below the threshold, otherwise the check-in status. */
export const finalStatus = (initialStatus, worked, halfDayThresholdMinutes) =>
  worked < halfDayThresholdMinutes ? 'HALF_DAY' : initialStatus;

/**
 * Integrity flags from server-side measurements and client-reported signals. Flags never reject an
 * attempt on their own: they mark the record for review (GPS and photos are evidence, not proof).
 */
export const integrityFlags = ({ accuracyM, maxAccuracyM, distanceM, radiusM, mockLocation, capturedAt, now }) => {
  const flags = [];
  if (mockLocation === true) flags.push('CLIENT_REPORTED_MOCK_LOCATION');
  if (accuracyM > maxAccuracyM * 0.8) flags.push('ACCURACY_NEAR_LIMIT');
  if (distanceM > radiusM * 0.9) flags.push('NEAR_GEOFENCE_EDGE');
  if (capturedAt && Math.abs(new Date(capturedAt).getTime() - now.getTime()) > 120_000) {
    flags.push('CLIENT_CLOCK_SKEW');
  }
  return flags;
};
