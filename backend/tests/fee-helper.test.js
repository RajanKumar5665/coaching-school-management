import { describe, expect, it } from 'vitest';

import { computeDiscountTotal, splitDiscount, statusForPaid } from '../src/modules/fee/fee.helper.js';

describe('fee money helpers (integer paise)', () => {
  it('caps combined fixed + percentage discounts at the total', () => {
    expect(computeDiscountTotal(100_000, [{ discountType: 'PERCENT', percentBps: 1000 }])).toBe(10_000);
    expect(
      computeDiscountTotal(100_000, [
        { discountType: 'FIXED', amountPaise: 5_000 },
        { discountType: 'PERCENT', percentBps: 2500 },
      ]),
    ).toBe(30_000);
    expect(computeDiscountTotal(1_000, [{ discountType: 'FIXED', amountPaise: 5_000 }])).toBe(1_000);
  });

  it('splits a discount proportionally and always sums exactly', () => {
    const amounts = [33_333, 33_333, 33_334];
    const shares = splitDiscount(amounts, 10_001);
    expect(shares.reduce((a, b) => a + b, 0)).toBe(10_001);
    shares.forEach((share, i) => expect(share).toBeLessThanOrEqual(amounts[i]));
  });

  it('never gives an installment more discount than its amount', () => {
    const amounts = [1, 1, 99_998];
    const shares = splitDiscount(amounts, 99_999);
    expect(shares.reduce((a, b) => a + b, 0)).toBe(99_999);
    shares.forEach((share, i) => expect(share).toBeLessThanOrEqual(amounts[i]));
  });

  it('handles very large amounts without float error', () => {
    const shares = splitDiscount([90_000_000, 90_000_000], 179_999_999);
    expect(shares.reduce((a, b) => a + b, 0)).toBe(179_999_999);
  });

  it('derives invoice status from the paid amount', () => {
    const invoice = { grossPaise: 1000, discountPaise: 100, lateFeePaise: 50 };
    expect(statusForPaid(invoice, 0)).toBe('UNPAID');
    expect(statusForPaid(invoice, 500)).toBe('PARTIALLY_PAID');
    expect(statusForPaid(invoice, 950)).toBe('PAID');
    expect(statusForPaid({ grossPaise: 1000, discountPaise: 1000, lateFeePaise: 0 }, 0)).toBe('PAID');
  });
});
