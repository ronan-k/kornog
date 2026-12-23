/** How a position and the age of a reading are written. */
import { L } from '../i18n';

/** Whole degrees and minutes to two decimals (18 m), in hundredths of a minute so that 59,999′ carries over. */
function degMin(v: number): { deg: number; min: number } {
  const hundredths = Math.round(Math.abs(v) * 6000);
  return { deg: Math.floor(hundredths / 6000), min: (hundredths % 6000) / 100 };
}

/** Minutes with two decimals: « 21,60 ». */
const minutesText = (min: number, decimal: string): string => min.toFixed(2).padStart(5, '0').replace('.', decimal);

/** « 48° 21,60′ N » and « 004° 36,00′ O ». */
export function formatDm(lat: number, lon: number): { lat: string; lon: string } {
  const one = (v: number, digits: number, side: string) => {
    const { deg, min } = degMin(v);
    return `${String(deg).padStart(digits, '0')}° ${minutesText(min, L(',', '.'))}′ ${side}`;
  };
  return { lat: one(lat, 2, lat < 0 ? 'S' : 'N'), lon: one(lon, 3, lon < 0 ? L('O', 'W') : 'E') };
}

/** « 40 s », « 4 min », « 2 h 05 ». */
export function ageText(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}\u00a0s`;
  const min = Math.round(s / 60);
  return min < 60 ? `${min}\u00a0min` : `${Math.floor(min / 60)}\u00a0h\u00a0${String(min % 60).padStart(2, '0')}`;
}
