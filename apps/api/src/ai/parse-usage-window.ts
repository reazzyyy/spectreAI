const DEFAULT_LOOKBACK_DAYS = 30;
const MAX_WINDOW_DAYS = 92;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface UsageWindow {
  from: Date;
  to: Date;
}

/**
 * Bounded report window. Missing bounds fall back to the last 30 days; the
 * window is capped at 92 days so the aggregation stays cheap.
 */
export function parseUsageWindow(fromRaw?: string, toRaw?: string): UsageWindow | null {
  const to = toRaw === undefined ? new Date() : parseDate(toRaw);
  if (!to) {
    return null;
  }
  const fallbackFrom = new Date(to.getTime() - DEFAULT_LOOKBACK_DAYS * DAY_MS);
  const from = fromRaw === undefined ? fallbackFrom : parseDate(fromRaw);
  if (!from) {
    return null;
  }
  if (from.getTime() >= to.getTime()) {
    return null;
  }
  if (to.getTime() - from.getTime() > MAX_WINDOW_DAYS * DAY_MS) {
    return null;
  }
  return { from, to };
}

function parseDate(raw: string): Date | null {
  if (raw.trim() === "") {
    return null;
  }
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? null : date;
}
