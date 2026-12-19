/**
 * Local calendar day of a unix time, as `YYYY-MM-DD`.
 *
 * `zone` is the place's IANA time zone (preferred: follows daylight-saving changes inside a
 * 16-day forecast) or, when only that is known, a fixed UTC offset in seconds.
 */
export type DayZone = string | number;

const formats = new Map<string, Intl.DateTimeFormat>();

function formatFor(tz: string): Intl.DateTimeFormat | null {
  let f = formats.get(tz);
  if (!f) {
    try {
      f = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' });
    } catch {
      return null;
    }
    formats.set(tz, f);
  }
  return f;
}

export function dayKey(unixSeconds: number, zone: DayZone, fallbackOffsetSeconds = 0): string {
  if (typeof zone === 'string') {
    const f = formatFor(zone);
    if (f) return f.format(new Date(unixSeconds * 1000));
    zone = fallbackOffsetSeconds;
  }
  return new Date((unixSeconds + zone) * 1000).toISOString().slice(0, 10);
}
