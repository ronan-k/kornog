import { describe, expect, it } from 'vitest';
import { particleLabel, particleLook } from '../../src/layers/particle-look';
import { getLayer, LAYERS } from '../../src/layers/registry';

const look = (id: string, dark = false) => particleLook(getLayer(id)!, dark)!;

describe('particle look', () => {
  it('does not take currents for waves: lines along the flow, visible from a weak current', () => {
    const c = look('currents');
    expect(c.family).toBe('current');
    expect(c.config.shape).toBe('point');
    expect(c.config.calmThreshold).toBeLessThanOrEqual(0.1);
    // 2 m/s must read as strong, 0.1 m/s must still move
    expect(2 * c.config.speedPxPerSec!).toBeGreaterThan(35);
  });

  it('draws waves as crests across their direction, without a trail', () => {
    for (const id of ['waves', 'swell', 'windwaves']) {
      const { config } = look(id);
      expect(config.shape).toBe('dash');
      expect(config.sizePx).toBeGreaterThan(3 * config.dashLengthPx!);
      expect(config.fadeOpacity).toBeLessThan(0.7);
    }
  });

  it('makes swell longer and calmer than the wind sea', () => {
    const [swell, sea] = [look('swell').config, look('windwaves').config];
    expect(swell.sizePx).toBeGreaterThan(sea.sizePx);
    expect(swell.speedPxPerSec!).toBeLessThan(sea.speedPxPerSec!);
    expect(look('swell').density).toBeLessThan(look('windwaves').density);
  });

  it('makes gusts livelier than the mean wind', () => {
    expect(look('gust').config.speedPxPerSec!).toBeGreaterThan(look('wind').config.speedPxPerSec!);
  });

  it('lets rain and snow fall from the precipitation field itself, snow slower and round', () => {
    for (const id of ['precip', 'rain', 'showers', 'snowfall']) expect(look(id)).toMatchObject({ from: 'field', config: { mode: 'rain' } });
    // Points ignore the value in this library and would snow everywhere: a flake is a dash as long as wide
    const flake = look('snowfall').config;
    expect(flake.shape).toBe('dash');
    expect(flake.dashLengthPx).toBe(flake.sizePx);
    expect(look('snowfall').config.speedPxPerSec!).toBeLessThan(look('rain').config.speedPxPerSec! / 4);
  });

  it('keeps the wind discreet over fields that are not wind, and says it is the wind', () => {
    for (const id of ['temp', 'rh', 'clouds', 'pressure', 'cape']) {
      const l = look(id);
      expect(l.family).toBe('context');
      expect(l.config.opacity!).toBeLessThan(look('wind').config.opacity!);
      expect(l.density).toBeLessThan(1);
      expect(particleLabel(getLayer(id)!)).toBe('Particules : le vent');
    }
  });

  it('has no particles for the chart nor for layers without a direction or a wind', () => {
    for (const id of ['chart', 'sst', 'pm25', 'snowdepth', 'waveperiod']) expect(particleLook(getLayer(id)!, false)).toBeNull();
  });

  it('names what the particles show wherever there are any', () => {
    for (const l of LAYERS) expect(particleLabel(l) === null).toBe(particleLook(l, false) === null);
    expect(particleLabel(getLayer('currents')!)).toContain('courant');
    expect(particleLabel(getLayer('swell')!)).toContain('crêtes');
  });
});
