const IST_DATE = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kolkata',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** Today's calendar date in India as 'YYYY-MM-DD' (attendance and due dates use IST days). */
export const todayInIndia = (now = new Date()) => IST_DATE.format(now);

/** Adds whole days to a YYYY-MM-DD calendar date. */
export const addDays = (date, days) => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};
