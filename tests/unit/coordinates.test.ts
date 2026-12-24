import { describe, expect, it } from 'vitest';
import { parseCoordinates } from '../../src/tools/search';
import { formatLatLon } from '../../src/tools/geo';

const near = (text: string, lat: number, lon: number) => {
  const at = parseCoordinates(text);
  expect(at, text).not.toBeNull();
  expect(at!.lat, text).toBeCloseTo(lat, 4);
  expect(at!.lon, text).toBeCloseTo(lon, 4);
};

describe('coordinates typed in the search', () => {
  it('reads back the position as the app writes it', () => {
    for (const [lat, lon] of [[47.5687, -2.875], [-36.84, 174.76], [0.5, -0.25]]) near(formatLatLon(lat, lon), Math.round(lat * 6000) / 6000, Math.round(lon * 6000) / 6000);
  });
  it('degrees and minutes as on a chart, a pilot book or a GPS', () => {
    for (const t of ['47°34,12′ N, 2°52,5′ O', "47°34.12'N 2°52.5'W", '47 34.12 N 2 52.5 W', 'N 47°34.12 W 002°52.50', 'n47 34,12 o2 52,5', "2°52.5'W 47°34.12'N", '47°34,12 -2°52,5']) near(t, 47.56867, -2.875);
  });
  it('seconds, and decimal degrees with their letters', () => {
    near('47°34\'12"N 2°52\'30"W', 47.57, -2.875);
    near('47.57° N, 2.875° W', 47.57, -2.875);
    near('47,57N 2,875O', 47.57, -2.875);
  });
  it('decimal degrees stay as they were', () => {
    near('48.38, -4.49', 48.38, -4.49);
    near('48,38 -4,49', 48.38, -4.49);
  });
  it('nothing doubtful is guessed', () => {
    for (const t of ['47 34 2 52', '47°64 N 2°52 W', '47°34 N 2°52 N', '95°10 N 2°52 W', '-47°34 N 2°52 W', '47.5°34 N 2°52 W', 'N', '47°34 N', 'Port N 2', 'Brest', '']) expect(parseCoordinates(t), t).toBeNull();
  });
});
