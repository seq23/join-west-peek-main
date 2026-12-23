/**
 * When The Update's built form is open on joinwestpeek.com.
 *
 * The Update is quarterly. The first window ran October 2026 (Oct 1 00:00 to Oct 31 23:59:59,
 * America/New_York). The same shape repeats in the first month of every quarter: January, April,
 * July, October. So the page never goes stale and never needs a new date typed in each quarter.
 * (The cadence beyond October 2026 is inferred from "quarterly"; an Update form made in Network OS
 * still wins whenever one is open, see functions/update.js.)
 *
 * Pure and offline: Intl does the New York clock (daylight saving included), no library.
 */
const OPEN_MONTHS = [1, 4, 7, 10];
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const NY = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York', hourCycle: 'h23',
  year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric',
});

function nyParts(ms) {
  const p = {};
  for (const { type, value } of NY.formatToParts(new Date(ms))) p[type] = Number(value);
  return { year: p.year, month: p.month, day: p.day, hour: p.hour };
}

/** The instant (ms) of 00:00 New York time on the 1st of `month` (1-12) of `year`. */
function firstOfMonthNy(year, month) {
  for (const utcHour of [4, 5]) { // EDT is UTC-4, EST is UTC-5
    const ms = Date.UTC(year, month - 1, 1, utcHour);
    const p = nyParts(ms);
    if (p.year === year && p.month === month && p.day === 1 && p.hour === 0) return ms;
  }
  throw new Error(`update-window: no New York midnight for ${year}-${month}`);
}

/**
 * @param {number} nowMs a time in ms. Not a finite number: closed, no date (callers fail closed).
 * @returns {{ open: boolean, opensAt: number|null, opensLabel: string, quarter: string }}
 *   opensAt: when the open window began (open) or the next one begins (closed).
 */
export function updateWindowAt(nowMs) {
  if (!Number.isFinite(nowMs)) return { open: false, opensAt: null, opensLabel: '', quarter: '' };
  const { year, month } = nyParts(nowMs);
  if (OPEN_MONTHS.includes(month)) {
    return { open: true, opensAt: firstOfMonthNy(year, month), opensLabel: `${MONTH_NAMES[month - 1]} 1, ${year}`, quarter: `Q${(month - 1) / 3 + 1} ${year}` };
  }
  const nextMonth = OPEN_MONTHS.find((m) => m > month) ?? OPEN_MONTHS[0];
  const nextYear = nextMonth > month ? year : year + 1;
  return { open: false, opensAt: firstOfMonthNy(nextYear, nextMonth), opensLabel: `${MONTH_NAMES[nextMonth - 1]} 1, ${nextYear}`, quarter: `Q${(nextMonth - 1) / 3 + 1} ${nextYear}` };
}
