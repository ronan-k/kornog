import { describe, expect, it } from 'vitest';
import { getModel } from '../../src/data/catalogue';
import { describeSwitch, effectiveModel, extendTimeline, fallbackChain, type HorizonEntry } from '../../src/data/horizon';
import type { Step } from '../../src/data/runs';

const H = 3_600_000;
const T0 = Date.UTC(2026, 11, 19, 0, 0); // sam. 19 déc. 00:00 UTC

const entry = (id: string, hours: number | null): HorizonEntry => ({ model: getModel(id)!, end: hours === null ? null : T0 + hours * H });
const catalogue = (): HorizonEntry[] => [
  entry('arome', 51),
  entry('arome_hd', 48),
  entry('arpege_europe', 102),
  entry('arpege_world', 114),
  entry('ecmwf_ifs', 360),
  entry('gfs', 384),
  entry('icon_d2', 48)
];

describe('fallbackChain', () => {
  it('puts the same provider\'s longer models first, shortest horizon first, then ECMWF IFS', () => {
    const ids = fallbackChain(getModel('arome')!, catalogue()).map((e) => e.model.id);
    expect(ids.slice(0, 3)).toEqual(['arpege_europe', 'arpege_world', 'ecmwf_ifs']);
    expect(ids).not.toContain('arome');
    expect(ids).not.toContain('arome_hd'); // shorter than AROME: never a fallback
  });

  it('goes straight to ECMWF IFS for a regional model of another provider', () => {
    const ids = fallbackChain(getModel('icon_d2')!, catalogue()).map((e) => e.model.id);
    expect(ids[0]).toBe('ecmwf_ifs');
  });

  it('skips regional models that do not cover the place', () => {
    const chain = fallbackChain(getModel('arome')!, catalogue(), { lon: -60, lat: 5 });
    expect(chain.map((e) => e.model.id)).not.toContain('arpege_europe');
    expect(chain[0].model.id).toBe('arpege_world');
  });

  it('only offers models of the same kind', () => {
    const wam = [entry('ecmwf_wam', 240), entry('mf_wave', 120), entry('arome', 51)];
    const ids = fallbackChain(getModel('mf_wave')!, wam).map((e) => e.model.id);
    expect(ids).toEqual(['ecmwf_wam']);
  });
});

describe('effectiveModel', () => {
  it('keeps the chosen model while the time is within its horizon', () => {
    const r = effectiveModel(getModel('arome')!, T0 + 30 * H, catalogue());
    expect(r.model.id).toBe('arome');
    expect(r.switched).toBe(false);
  });

  it('keeps the chosen model exactly at its last step', () => {
    expect(effectiveModel(getModel('arome')!, T0 + 51 * H, catalogue()).switched).toBe(false);
  });

  it('moves AROME to ARPEGE Europe just past its end', () => {
    const r = effectiveModel(getModel('arome')!, T0 + 52 * H, catalogue());
    expect(r.model.id).toBe('arpege_europe');
    expect(r.chosen.id).toBe('arome');
    expect(r.switched).toBe(true);
    expect(r.chosenEnd).toBe(T0 + 51 * H);
  });

  it('moves on to ARPEGE Monde, then ECMWF, as the time goes further', () => {
    expect(effectiveModel(getModel('arome')!, T0 + 110 * H, catalogue()).model.id).toBe('arpege_world');
    expect(effectiveModel(getModel('arome')!, T0 + 200 * H, catalogue()).model.id).toBe('ecmwf_ifs');
  });

  it('comes back to the chosen model when the time returns within range', () => {
    const far = effectiveModel(getModel('arome')!, T0 + 200 * H, catalogue());
    const back = effectiveModel(getModel('arome')!, T0 + 10 * H, catalogue());
    expect(far.switched).toBe(true);
    expect(back.switched).toBe(false);
    expect(back.model.id).toBe('arome');
  });

  it('never goes past ECMWF IFS to another global model', () => {
    expect(effectiveModel(getModel('arome')!, T0 + 370 * H, catalogue()).uncovered).toBe(true);
  });

  it('uses ECMWF IFS for ICON-D2', () => {
    expect(effectiveModel(getModel('icon_d2')!, T0 + 60 * H, catalogue()).model.id).toBe('ecmwf_ifs');
  });

  it('ignores candidates whose horizon is unknown', () => {
    const c = [entry('arome', 51), entry('arpege_europe', null), entry('arpege_world', 114), entry('ecmwf_ifs', 360)];
    expect(effectiveModel(getModel('arome')!, T0 + 60 * H, c).model.id).toBe('arpege_world');
  });

  it('stays on the chosen model when nothing covers the time (the map clamps)', () => {
    const r = effectiveModel(getModel('arome')!, T0 + 900 * H, catalogue());
    expect(r.model.id).toBe('arome');
    expect(r.switched).toBe(false);
    expect(r.uncovered).toBe(true);
  });

  it('does not switch a global model that has no known horizon yet', () => {
    const r = effectiveModel(getModel('arome')!, T0 + 900 * H, [entry('arome', null)]);
    expect(r.switched).toBe(false);
  });
});

describe('ofModel', () => {
  it('elides before a vowel only', async () => {
    const { ofModel } = await import('../../src/data/horizon');
    expect(ofModel('AROME')).toBe('d’AROME');
    expect(ofModel('ECMWF')).toBe('d’ECMWF');
    expect(ofModel('GFS')).toBe('de GFS');
  });
});

describe('describeSwitch', () => {
  it('words the notice in French with the end day and hour', () => {
    const r = effectiveModel(getModel('arome')!, T0 + 60 * H, catalogue());
    // 21 déc. 03:00 UTC = 04:00 à Paris
    expect(describeSwitch(r, 'Europe/Paris')).toBe('AROME s’arrête le lun. 21 à 04:00 : affichage d’ARPEGE Europe au-delà');
  });
  it('is null when nothing is switched', () => {
    expect(describeSwitch(effectiveModel(getModel('arome')!, T0, catalogue()), 'Europe/Paris')).toBeNull();
  });
});

describe('extendTimeline', () => {
  const steps = (from: number, to: number, every: number, run = 0): Step[] => {
    const out: Step[] = [];
    for (let h = from; h <= to; h += every) out.push({ time: new Date(T0 + h * H), run: new Date(T0 + run * H) });
    return out;
  };
  it('appends later steps of each fallback in order, never going back in time', () => {
    const own = steps(0, 51, 1);
    const ext = extendTimeline(own, [steps(0, 102, 3, -6), steps(0, 360, 6, -12)]);
    expect(ext.length).toBeGreaterThan(own.length);
    for (let i = 1; i < ext.length; i++) expect(ext[i].time.getTime()).toBeGreaterThan(ext[i - 1].time.getTime());
    expect(ext[ext.length - 1].time.getTime()).toBe(T0 + 360 * H);
    expect(ext.slice(0, own.length)).toEqual(own);
  });
  it('returns the chosen steps untouched when there is no fallback', () => {
    const own = steps(0, 10, 1);
    expect(extendTimeline(own, [])).toBe(own);
  });
});
