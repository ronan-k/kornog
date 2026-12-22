import { describe, expect, it, vi } from 'vitest';
vi.mock('maplibre-gl', () => ({ Map: class {} }));
vi.mock('../../src/layers/controller', () => ({ WeatherController: class {} }));
import { MODELS } from '../../src/data/catalogue';
import { SplitView } from '../../src/map/split';
import { DEFAULT_STATE, Store } from '../../src/state/store';

describe('default pair of the comparison', () => {
  it('compares two centres, not two grids of the same model', () => {
    const provider = (id: string) => MODELS.find((m) => m.id === id)!.provider;
    for (const model of ['ecmwf_ifs', 'gfs', 'arome']) {
      const store = new Store({ ...DEFAULT_STATE, layer: 'wind', models: { ...DEFAULT_STATE.models, atmosphere: model } });
      expect(provider(SplitView.defaultModel({ store } as never))).not.toBe(provider(model));
    }
  });
});
