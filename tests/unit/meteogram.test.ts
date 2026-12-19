import { describe, expect, it } from 'vitest';
import { DEFAULT_UNITS } from '../../src/data/units';
import { dailySummary, prepareMeteogram, type ForecastResponse } from '../../src/panels/meteogram';
import fixture from '../fixtures/panels/forecast-short.json';

/*
 * Fixture: 6 hourly steps from 2026-12-19 07:00 UTC (08:00 Europe/Paris); the model's data
 * ends after step 3 (steps 4 and 5 are null for every variable except is_day).
 */
const response = fixture as unknown as ForecastResponse;

describe('meteogram data preparation', () => {
  it('keeps the time axis in UNIX seconds', () => {
    const m = prepareMeteogram(response, DEFAULT_UNITS);
    expect(m.time).toEqual(fixture.hourly.time);
  });

  it('converts wind to the user unit (10 m/s = 36 km/h, 19.4 kt)', () => {
    const kmh = prepareMeteogram(response, { ...DEFAULT_UNITS, speed: 'kmh' });
    expect(kmh.windSpeed[0]).toBeCloseTo(36, 6);
    expect(kmh.windGusts[0]).toBeCloseTo(54, 6);
    const kt = prepareMeteogram(response, { ...DEFAULT_UNITS, speed: 'kt' });
    expect(kt.windSpeed[0]).toBeCloseTo(19.44, 2);
  });

  it('converts temperature, dew point and pressure', () => {
    const m = prepareMeteogram(response, { ...DEFAULT_UNITS, temperature: 'F', pressure: 'inHg' });
    expect(m.temperature[0]).toBeCloseTo(41, 6); // 5 °C
    expect(m.dewPoint[0]).toBeCloseTo(35.6, 6); // 2 °C
    expect(m.pressure[0]).toBeCloseTo(29.92, 2); // 1013.25 hPa
  });

  it('splits precipitation into rain and snow (water equivalent)', () => {
    const m = prepareMeteogram(response, DEFAULT_UNITS);
    // step 1: total 2 mm, rain 0.5 + showers 0.5 -> rain 1 mm, snow 1 mm
    expect(m.rain[1]).toBeCloseTo(1, 6);
    expect(m.snow[1]).toBeCloseTo(1, 6);
    // step 2: all liquid
    expect(m.rain[2]).toBeCloseTo(0.4, 6);
    expect(m.snow[2]).toBe(0);
    const inches = prepareMeteogram(response, { ...DEFAULT_UNITS, precipitation: 'in' });
    expect(inches.rain[1]).toBeCloseTo(1 / 25.4, 6);
  });

  it('keeps nulls after the horizon as gaps, not zeros', () => {
    const m = prepareMeteogram(response, DEFAULT_UNITS);
    expect(m.temperature.slice(4)).toEqual([null, null]);
    expect(m.windSpeed.slice(4)).toEqual([null, null]);
    expect(m.rain.slice(4)).toEqual([null, null]);
    expect(m.snow.slice(4)).toEqual([null, null]);
    expect(m.lastIndex).toBe(3);
  });

  it('keeps wind direction in degrees and day/night flags unconverted', () => {
    const m = prepareMeteogram(response, { ...DEFAULT_UNITS, speed: 'kt' });
    expect(m.windDirection[0]).toBe(270);
    expect(m.isDay).toEqual([0, 0, 1, 1, 1, 0]);
  });
});

describe('daily summary', () => {
  it('groups hours by local day with min/max, rain total and max gust', () => {
    const days = dailySummary(prepareMeteogram(response, { ...DEFAULT_UNITS, speed: "kmh" }), response.timezone, response.utc_offset_seconds);
    expect(days).toHaveLength(1);
    expect(days[0].min).toBe(5);
    expect(days[0].max).toBe(8);
    expect(days[0].precipitation).toBeCloseTo(2.4, 6);
    expect(days[0].gust).toBeCloseTo(54, 6);
  });
});
