/** High and low waters of a sampled sea level series. */
export interface TideExtreme {
  kind: 'high' | 'low';
  /** Unix seconds, refined between the hourly samples. */
  t: number;
  /** Metres, above the reference of the series. */
  h: number;
}

/**
 * High and low waters from an hourly sea level series. A turning point is refined with the
 * parabola through it and its two neighbours, which places it within minutes of the hour grid.
 */
export function tideExtremes(time: number[], level: (number | null)[]): TideExtreme[] {
  const out: TideExtreme[] = [];
  for (let i = 1; i < level.length - 1; i++) {
    const a = level[i - 1];
    const b = level[i];
    const c = level[i + 1];
    if (a === null || b === null || c === null) continue;
    const high = b > a && b >= c;
    const low = b < a && b <= c;
    if (!high && !low) continue;
    const denom = a - 2 * b + c;
    const offset = denom === 0 ? 0 : Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / denom));
    const step = time[i + 1] - time[i];
    out.push({ kind: high ? 'high' : 'low', t: Math.round(time[i] + offset * step), h: b - 0.25 * (a - c) * offset });
  }
  return out;
}
