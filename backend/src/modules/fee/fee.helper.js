/**
 * Pure money helpers. All amounts are integer paise; BigInt is used for products that could
 * exceed Number.MAX_SAFE_INTEGER.
 */

/** Total discount for a fee total: fixed amounts plus percentage (basis points), capped at the total. */
export const computeDiscountTotal = (totalPaise, discounts) => {
  let sum = 0;
  for (const d of discounts) {
    if (d.discountType === 'FIXED') {
      sum += d.amountPaise;
    } else {
      sum += Number((BigInt(totalPaise) * BigInt(d.percentBps)) / 10_000n);
    }
  }
  return Math.min(sum, totalPaise);
};

/**
 * Splits a discount across installments in proportion to their amounts. Floors each share, then
 * hands out the leftover paise from the last installment backwards without exceeding any amount.
 * The result always sums to discountPaise exactly.
 */
export const splitDiscount = (amounts, discountPaise) => {
  const total = amounts.reduce((a, b) => a + b, 0);
  if (discountPaise <= 0 || total === 0) return amounts.map(() => 0);
  const shares = amounts.map((a) => Number((BigInt(discountPaise) * BigInt(a)) / BigInt(total)));
  let remainder = discountPaise - shares.reduce((a, b) => a + b, 0);
  for (let i = amounts.length - 1; i >= 0 && remainder > 0; i -= 1) {
    const room = amounts[i] - shares[i];
    const give = Math.min(room, remainder);
    shares[i] += give;
    remainder -= give;
  }
  return shares;
};

export const netPayable = (invoice) => invoice.grossPaise - invoice.discountPaise + invoice.lateFeePaise;

/** Invoice status that the DB CHECK constraint expects for a given paid amount. */
export const statusForPaid = (invoice, paidPaise) => {
  const net = netPayable(invoice);
  if (paidPaise === 0) return net === 0 ? 'PAID' : 'UNPAID';
  return paidPaise >= net ? 'PAID' : 'PARTIALLY_PAID';
};

// Recurring fees --------------------------------------------------------------
// Periods are the first day of a month as 'YYYY-MM-01'. All maths is on calendar months, never on Date objects,
// so time zones cannot shift a period.

export const FREQUENCY_MONTHS = Object.freeze({ MONTHLY: 1, QUARTERLY: 3, HALF_YEARLY: 6, YEARLY: 12 });

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const monthIndex = (period) => {
  const [year, month] = period.split('-').map(Number);
  return year * 12 + (month - 1);
};
const fromIndex = (index) => {
  const year = Math.floor(index / 12);
  return `${year}-${String((index % 12) + 1).padStart(2, '0')}-01`;
};

/** 'YYYY-MM' or 'YYYY-MM-DD' -> 'YYYY-MM-01'. */
export const toPeriod = (value) => `${value.slice(0, 7)}-01`;

export const addMonths = (period, months) => fromIndex(monthIndex(period) + months);

/** True when a recurring fee bills a period starting at `period` (inside its window and on its cadence). */
export const isBillingPeriod = ({ frequency, startMonth, endMonth }, period) => {
  const offset = monthIndex(period) - monthIndex(startMonth);
  if (offset < 0) return false;
  if (endMonth && monthIndex(period) > monthIndex(endMonth)) return false;
  return offset % FREQUENCY_MONTHS[frequency] === 0;
};

/** Due date of a period: its first month with the fee's due day (1-28, so every month has it). */
export const dueDateFor = (period, dueDay) => `${period.slice(0, 8)}${String(dueDay).padStart(2, '0')}`;

/** Last day of the period, as 'YYYY-MM-DD'. */
export const periodEnd = (period, frequency) => {
  const next = addMonths(period, FREQUENCY_MONTHS[frequency]);
  const [y, m] = next.split('-').map(Number);
  const last = new Date(Date.UTC(y, m - 1, 0));
  return last.toISOString().slice(0, 10);
};

/** "Dec 2026" for a monthly fee, "Dec 2026 – Feb 2027" for longer periods. */
export const periodLabel = (period, frequency) => {
  const label = (p) => `${MONTH_NAMES[Number(p.slice(5, 7)) - 1]} ${p.slice(0, 4)}`;
  const months = FREQUENCY_MONTHS[frequency];
  return months === 1 ? label(period) : `${label(period)} – ${label(addMonths(period, months - 1))}`;
};
