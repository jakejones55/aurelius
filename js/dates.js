// Dates are handled as local "YYYY-MM-DD" keys so a daily note never drifts across time zones.
const pad = (n) => String(n).padStart(2, '0');

export const toKey = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

export function fromKey(key) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d, 12);
}

export function isKey(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && toKey(fromKey(value)) === value;
}

export function addDays(key, n) {
  const d = fromKey(key);
  d.setDate(d.getDate() + n);
  return toKey(d);
}

const fmt = (opts) => {
  const f = new Intl.DateTimeFormat(undefined, opts);
  return (value) => f.format(typeof value === 'string' ? fromKey(value) : new Date(value));
};

export const longDate = fmt({ weekday: 'long', month: 'long', day: 'numeric' });
export const fullDate = fmt({ weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
export const shortDate = fmt({ month: 'short', day: 'numeric' });
export const monthYear = fmt({ month: 'long', year: 'numeric' });
export const weekdayShort = fmt({ weekday: 'short' });
export const clock = fmt({ hour: 'numeric', minute: '2-digit' });

/** The 14 days shown above a daily note, keeping the selected day in the most recent week. */
export function stripDays(selected, today) {
  const ahead = addDays(selected, 3);
  const end = selected > today ? selected : ahead < today ? ahead : today;
  return Array.from({ length: 14 }, (_, i) => addDays(end, i - 13));
}
