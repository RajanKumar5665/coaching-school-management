const count = new Intl.NumberFormat('en-IN');
const money = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 2 });
const date = new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium' });

export const formatCount = (value) => (value == null ? '—' : count.format(value));

/** Money is integer paise everywhere; rupees exist only on screen. */
export const formatPaise = (paise) => {
  if (paise == null) return '—';
  const n = typeof paise === 'string' ? Number(paise) : paise;
  return money.format(n / 100);
};

/** "1500" / "1500.5" / "1500.50" rupees -> 150050 paise, without floating-point maths. */
export const rupeesToPaise = (text) => {
  const value = String(text ?? '').trim();
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(value)) return null;
  const [rupees, fraction = ''] = value.split('.');
  return Number(rupees) * 100 + Number(fraction.padEnd(2, '0'));
};

export const formatDate = (value) => {
  if (!value) return '—';
  const parsed = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T00:00:00`) : new Date(value);
  return Number.isFinite(parsed.getTime()) ? date.format(parsed) : '—';
};

const ACRONYMS = new Set(['UPI']);

/** 'BANK_TRANSFER' -> 'Bank transfer'; known acronyms stay upper case. */
export const humanize = (value) => {
  if (!value) return '—';
  if (ACRONYMS.has(value)) return value;
  const text = String(value).replaceAll('_', ' ').toLowerCase();
  return text.charAt(0).toUpperCase() + text.slice(1);
};

/** Today in India as YYYY-MM-DD (attendance days are IST calendar days). */
export const todayInIndia = () =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
