import { describe, expect, it } from 'vitest';
import { DEFAULT_MODEL_BY_KIND, frenchFirst, METEO_FRANCE_FIRST_API, MODELS, modelCovers, pickerGroups, POINT_MODELS } from '../../src/data/catalogue';
import { DEFAULT_SOUNDING_MODEL, SOUNDING_MODELS } from '../../src/panels/skewt/skewt';

const atmosphere = MODELS.filter((m) => m.kind === 'atmosphere');
const at = (lon: number, lat: number) => (m: (typeof MODELS)[number]) => modelCovers(m, lon, lat);

describe('model display order', () => {
  it('puts a Météo-France group first: AROME variants, then ARPEGE Europe, then ARPEGE World', () => {
    const groups = pickerGroups(atmosphere, at(-4.5, 48.4)); // Brest
    expect(groups[0].title).toBe('Météo-France');
    expect(groups[0].models.map((m) => m.id)).toEqual(['arome', 'arome_hd', 'arpege_europe', 'arpege_world']);
    expect(groups.map((g) => g.title)).toEqual([
      'Météo-France',
      'Modèles mondiaux',
      'Modèles d’intelligence artificielle',
      'Modèles régionaux sur cette zone',
      'Modèles régionaux ailleurs'
    ]);
  });

  it('removes AROME and ARPEGE from every other group, and loses no model', () => {
    const groups = pickerGroups(atmosphere, at(-4.5, 48.4));
    const rest = groups.slice(1).flatMap((g) => g.models.map((m) => m.id));
    expect(rest.some((id) => id.startsWith('arome') || id.startsWith('arpege'))).toBe(false);
    const all = groups.flatMap((g) => g.models.map((m) => m.id));
    expect(all.sort()).toEqual(atmosphere.map((m) => m.id).sort());
  });

  it('keeps Météo-France first even where AROME does not cover the map centre', () => {
    const groups = pickerGroups(atmosphere, at(-74, 40.7)); // New York
    expect(groups[0].models[0].id).toBe('arome');
  });

  it('drops the Météo-France group for kinds without AROME or ARPEGE', () => {
    const waves = MODELS.filter((m) => m.kind === 'waves');
    expect(pickerGroups(waves, () => true)[0].title).toBe('Modèles mondiaux');
  });

  it('orders a flat list (split view) with AROME and ARPEGE first and keeps the rest stable', () => {
    const ids = frenchFirst(atmosphere, (m) => m.id).map((m) => m.id);
    expect(ids.slice(0, 4)).toEqual(['arome', 'arome_hd', 'arpege_europe', 'arpege_world']);
    const others = atmosphere.map((m) => m.id).filter((id) => !ids.slice(0, 4).includes(id));
    expect(ids.slice(4)).toEqual(others);
  });

  it('puts the Météo-France blend first in the comparison tab and the sounding list', () => {
    expect(frenchFirst(POINT_MODELS, (m) => m.api, METEO_FRANCE_FIRST_API)[0].api).toBe('meteofrance_seamless');
    expect(SOUNDING_MODELS[0].id).toBe('meteofrance_seamless');
  });

  it('leaves the defaults unchanged', () => {
    expect(DEFAULT_MODEL_BY_KIND.atmosphere).toBe('ecmwf_ifs');
    expect(DEFAULT_SOUNDING_MODEL).toBe('ecmwf_ifs025');
  });
});
