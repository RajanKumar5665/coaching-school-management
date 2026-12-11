import { describe, expect, it } from 'vitest';

import {
  addMonths,
  dueDateFor,
  isBillingPeriod,
  periodEnd,
  periodLabel,
  toPeriod,
} from '../src/modules/fee/fee.helper.js';

describe('recurring fee periods', () => {
  it('normalises and moves across year ends', () => {
    expect(toPeriod('2026-12')).toBe('2026-12-01');
    expect(toPeriod('2026-12-19')).toBe('2026-12-01');
    expect(addMonths('2026-11-01', 3)).toBe('2027-02-01');
    expect(addMonths('2027-01-01', -1)).toBe('2026-12-01');
  });

  it('follows the cadence inside the window', () => {
    const quarterly = { frequency: 'QUARTERLY', startMonth: '2026-04-01', endMonth: '2027-03-01' };
    expect(isBillingPeriod(quarterly, '2026-03-01')).toBe(false);
    expect(isBillingPeriod(quarterly, '2026-04-01')).toBe(true);
    expect(isBillingPeriod(quarterly, '2026-05-01')).toBe(false);
    expect(isBillingPeriod(quarterly, '2026-07-01')).toBe(true);
    expect(isBillingPeriod(quarterly, '2027-01-01')).toBe(true);
    expect(isBillingPeriod(quarterly, '2027-04-01')).toBe(false);
    expect(isBillingPeriod({ frequency: 'YEARLY', startMonth: '2026-06-01' }, '2030-06-01')).toBe(true);
  });

  it('computes due dates, period ends and labels', () => {
    expect(dueDateFor('2026-02-01', 5)).toBe('2026-02-05');
    expect(periodEnd('2028-02-01', 'MONTHLY')).toBe('2028-02-29');
    expect(periodEnd('2026-11-01', 'QUARTERLY')).toBe('2027-01-31');
    expect(periodLabel('2026-12-01', 'MONTHLY')).toBe('Dec 2026');
    expect(periodLabel('2026-12-01', 'QUARTERLY')).toBe('Dec 2026 – Feb 2027');
  });
});
