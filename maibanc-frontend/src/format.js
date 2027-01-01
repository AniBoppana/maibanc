export function formatCategory(category) {
  if (!category) return category;
  return category
    .toLowerCase()
    .split('_')
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

/** -12.5 → "−$12.50" */
export function formatMoney(n) {
  const abs = Math.abs(n ?? 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${n < 0 ? '−' : ''}$${abs}`;
}

/** Days travel as YYYY-MM-DD, without a time zone. "2026-03-05" → "Mar 5, 2026" */
export function formatDay(day, options = { month: 'short', day: 'numeric', year: 'numeric' }) {
  return day ? new Date(`${day.slice(0, 10)}T00:00:00Z`).toLocaleDateString('en-US', { ...options, timeZone: 'UTC' }) : '';
}

/** Today where the user is, which can differ from the server's day. */
export function localToday() {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** "trip, shared" → ["trip", "shared"] */
export const parseTags = (text) => text.split(',').map((t) => t.trim()).filter(Boolean);
