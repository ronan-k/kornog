import { describe, expect, it } from 'vitest';
import { firstWeather } from '../../src/layers/first-weather';
import { DEFAULT_STATE } from '../../src/state/store';

describe('firstWeather', () => {
  it('is the wind of the default model', () => {
    expect(firstWeather({ ...DEFAULT_STATE })).toEqual({ domain: 'ecmwf_ifs025', variable: 'wind_speed_10m' });
  });
  it('is nothing for a chart without its arrows', () => {
    expect(firstWeather({ ...DEFAULT_STATE, layer: 'chart', arrows: false })).toBeNull();
  });
});
