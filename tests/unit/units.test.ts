import { describe, expect, it } from 'vitest';
import { beaufort, compass, windFromText, convert, DEFAULT_UNITS, formatNumber, formatValue, toBase, windFromUV } from '../../src/data/units';

const p = { ...DEFAULT_UNITS, speed: 'kmh' as const };

describe('unit conversions', () => {
  it('converts 10 m/s to km/h, knots and Beaufort', () => {
    expect(convert(10, 'speed', { ...p, speed: 'kmh' })).toBeCloseTo(36, 5);
    expect(convert(10, 'speed', { ...p, speed: 'kt' })).toBeCloseTo(19.4, 1);
    expect(convert(10, 'speed', { ...p, speed: 'bft' })).toBe(5);
  });
  it('converts standard pressure to inHg', () => {
    expect(convert(1013.25, 'pressure', { ...p, pressure: 'inHg' })).toBeCloseTo(29.92, 2);
  });
  it('converts temperature and lengths', () => {
    expect(convert(100, 'temperature', { ...p, temperature: 'F' })).toBe(212);
    expect(convert(1000, 'length', { ...p, length: 'ft' })).toBeCloseTo(3280.84, 1);
    expect(convert(25.4, 'precipitation', { ...p, precipitation: 'in' })).toBe(1);
  });
  it('formats values in French with units', () => {
    expect(formatValue(12.34, 'speed', p)).toBe('44 km/h');
    expect(formatValue(-0.2, 'temperature', p)).toBe('0°C');
    expect(formatValue(2.5, 'precipitation', p, true)).toBe('2,5 mm/h');
    expect(formatValue(null, 'speed', p)).toBe('—');
  });
  it('maps Beaufort scale edges', () => {
    expect(beaufort(0.2)).toBe(0);
    expect(beaufort(33)).toBe(12);
  });
});

describe('wind from components', () => {
  it('u=3, v=4 gives 5 m/s from 217°', () => {
    const w = windFromUV(3, 4);
    expect(w.speed).toBeCloseTo(5, 6);
    expect(Math.round(w.direction)).toBe(217);
    expect(compass(w.direction)).toBe('SO');
  });
  it('a pure westerly (u>0) comes from the west', () => {
    expect(Math.round(windFromUV(5, 0).direction)).toBe(270);
  });
});

describe('sailing defaults', () => {
  it('shows wind in knots by default', () => {
    expect(DEFAULT_UNITS.speed).toBe('kt');
    // 10 m/s is 19.4 kt: the map stores m/s and is converted exactly once
    expect(formatValue(10, 'speed', DEFAULT_UNITS)).toMatch(/^19(,4)? nd$/);
  });
});

describe('sailing values at the edges', () => {
  const kt = { ...DEFAULT_UNITS, speed: 'kt' as const, length: 'm' as const };
  it('never prints a negative zero for a tide just below the datum', () => {
    expect(formatNumber(-0.04, 'waveHeight', kt)).toBe('0,0');
    expect(formatNumber(-0.02, 'speed', { ...kt, speed: 'ms' })).not.toMatch(/^[-−]/);
    expect(formatNumber(-0.4, 'waveHeight', kt)).toMatch(/^[-−]0,4$/);
  });

  it('places the Beaufort boundaries on the official limits', () => {
    expect(beaufort(13.89)).toBe(6);
    expect(beaufort(13.9)).toBe(7);
    expect(beaufort(17.2)).toBe(8);
    expect(beaufort(32.7)).toBe(12);
  });

  it('stores a Beaufort threshold as the lower limit of that force', () => {
    const bft = { ...DEFAULT_UNITS, speed: 'bft' as const };
    expect(toBase(7, 'speed', bft)).toBe(13.9);
    expect(convert(toBase(7, 'speed', bft), 'speed', bft)).toBe(7);
  });

  it('converts knots both ways', () => {
    expect(convert(10, 'speed', kt)).toBeCloseTo(19.438, 2);
    expect(toBase(convert(7.5, 'speed', kt), 'speed', kt)).toBeCloseTo(7.5, 6);
  });
});

describe('where the wind comes from, in a sentence', () => {
  it('is said as a sailor says it', () => {
    expect([270, 0, 45, 90, 180, 247, 359].map(windFromText)).toEqual(['d’ouest', 'du nord', 'du nord-est', 'd’est', 'du sud', 'd’ouest-sud-ouest', 'du nord']);
  });
});
