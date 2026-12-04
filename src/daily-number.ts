const FIRST_DAILY = Date.UTC(2026, 10, 1);

/** Daily #1 was 1 November 2026; the number follows the calendar day of the reader's own timezone. */
export function dailyNumber(date = new Date()): number {
  const day = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
  return Math.floor((day - FIRST_DAILY) / 86400000) + 1;
}
