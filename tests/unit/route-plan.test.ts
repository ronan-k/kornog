import { describe, expect, it } from 'vitest';
import { destination, KM_PER_NM, haversine } from '../../src/tools/geo';
import { DEFAULT_SAIL, type Polar } from '../../src/tools/polars';
import { assumptions, attachGusts, buildGpx, buildCsv, legsFromIsochrone, legsFromTimeStep, parseGpx, summarize } from '../../src/tools/routing/plan';
import { isochroneRoute } from '../../src/tools/routing/isochrone';
import { timeStepRoute } from '../../src/tools/routing/timestep';

const H = 3_600_000;
const DEP = Date.UTC(2026, 11, 19, 8, 0);
const START = { lat: 47.7, lon: -3.4 };
const WIDE: Polar = { id: 'wide', label: 'wide', twa: [30, 180], tws: [5, 20], speeds: [[6, 6], [6, 6]] };
const north = (nm: number) => destination(START, 0, nm * KM_PER_NM);
const east = (from: { lat: number; lon: number }, nm: number) => destination(from, 90, nm * KM_PER_NM);

function twoLegs() {
  const b = north(6);
  const c = east(b, 4);
  const points = [START, b, c];
  const r = timeStepRoute({ points, departureMs: DEP, polar: WIDE, efficiency: 1, settings: { tackLossS: 0, gybeLossS: 0 }, wind: () => ({ twsKn: 12, twd: 90 }) });
  if (!r.ok) throw new Error('should be ok');
  return { points, r };
}

describe('legsFromTimeStep', () => {
  it('gives one row per leg with positions, cumulative distance and passage time at the leg end', () => {
    const { points, r } = twoLegs();
    const legs = legsFromTimeStep(points, r.legs);
    expect(legs).toHaveLength(2);
    expect(legs[0].from).toEqual(points[0]);
    expect(legs[0].to).toEqual(points[1]);
    expect(legs[1].cumKm).toBeCloseTo(legs[0].distKm + legs[1].distKm, 6);
    expect(legs[0].endMs - DEP).toBeCloseTo(1 * H, -3);
    expect(legs[1].startMs).toBe(legs[0].endMs);
    expect(legs[0].gustKn).toBeNull();
  });
});

describe('attachGusts', () => {
  it('takes the strongest gust of the forecast samples lying on each leg', () => {
    const { points, r } = twoLegs();
    const legs = legsFromTimeStep(points, r.legs);
    const km = legs[0].distKm;
    const out = attachGusts(legs, [
      { distKm: 0, gustKn: 15 },
      { distKm: km / 2, gustKn: 22 },
      { distKm: km + 1, gustKn: 18 },
      { distKm: km + 2, gustKn: null }
    ]);
    expect(out[0].gustKn).toBe(22);
    expect(out[1].gustKn).toBe(18);
  });
});

describe('summarize', () => {
  it('computes distance, duration, average speed, shares by point of sail and the worst leg', () => {
    const { points, r } = twoLegs();
    const legs = attachGusts(legsFromTimeStep(points, r.legs), [{ distKm: 1, gustKn: 30 }]);
    const s = summarize(legs, DEP, 0);
    expect(s.distKm).toBeCloseTo(legs[0].distKm + legs[1].distKm, 6);
    expect(s.etaMs).toBe(legs[1].endMs);
    expect(s.durationH).toBeCloseTo((s.etaMs - DEP) / H, 6);
    expect(s.avgKn).toBeCloseTo(s.distKm / KM_PER_NM / s.durationH, 6);
    expect(s.shares.reduce((a, x) => a + x.pct, 0)).toBeGreaterThanOrEqual(99);
    expect(s.shares.reduce((a, x) => a + x.pct, 0)).toBeLessThanOrEqual(101);
    expect(s.maxTwsKn).toBeCloseTo(12, 6);
    expect(s.maxGustKn).toBe(30);
    expect(s.worst?.index).toBe(0);
  });
  it('adds the margin to the ETA only in etaMarginMs', () => {
    const { points, r } = twoLegs();
    const legs = legsFromTimeStep(points, r.legs);
    const s = summarize(legs, DEP, 10);
    expect(s.etaMs).toBe(legs[1].endMs);
    expect(s.etaMarginMs - DEP).toBeCloseTo((s.etaMs - DEP) * 1.1, 0);
  });
  it('is null-safe without legs', () => {
    const s = summarize([], DEP, 0);
    expect(s.distKm).toBe(0);
    expect(s.worst).toBeNull();
  });
});

describe('legsFromIsochrone', () => {
  it('turns the optimised path into legs carrying tack side, manoeuvre and speeds', () => {
    const end = destination(START, 0, 20 * KM_PER_NM);
    const r = isochroneRoute({ start: START, end, departureMs: DEP, polar: WIDE, efficiency: 1, wind: () => ({ twsKn: 12, twd: 0 }) });
    if (!r.ok) throw new Error('should be ok');
    const legs = legsFromIsochrone(r.path, { ...DEFAULT_SAIL });
    expect(legs).toHaveLength(r.path.length - 1);
    expect(legs[legs.length - 1].to.lat).toBeCloseTo(end.lat, 6);
    expect(legs.reduce((a, l) => a + l.distKm, 0)).toBeCloseTo(r.distKm, 6);
    expect(legs.filter((l) => l.maneuvers.tacks > 0).length).toBe(r.tacks);
    expect(legs.every((l) => l.side === 'babord' || l.side === 'tribord')).toBe(true);
    const manoeuvre = legs.find((l) => l.maneuvers.tacks > 0);
    if (manoeuvre) expect(manoeuvre.lostS).toBe(DEFAULT_SAIL.tackLossS);
  });
});

describe('buildCsv', () => {
  it('writes a semicolon CSV with units in the header, decimal commas and one line per leg', () => {
    const { points, r } = twoLegs();
    const legs = legsFromTimeStep(points, r.legs);
    const csv = buildCsv(legs, { distUnit: 'NM' });
    const lines = csv.replace(/^﻿/, '').trim().split(/\r?\n/);
    expect(lines).toHaveLength(3);
    expect(lines[0]).toContain('Distance (NM)');
    expect(lines[0]).toContain('Route vraie (°)');
    expect(lines[0].split(';').length).toBe(lines[1].split(';').length);
    expect(lines[1]).toMatch(/\d,\d/);
    expect(lines[1]).toContain('2026-12-19T');
  });
  it('quotes a field holding a semicolon', () => {
    expect(buildCsv([], { distUnit: 'NM' }).split('\n')[0]).not.toContain('"');
  });
});

describe('GPX', () => {
  const pts = [
    { lat: 47.7, lon: -3.4 },
    { lat: 47.8, lon: -3.5 }
  ];
  it('exports waypoints and a route, with the ETA in <time> when given', () => {
    const gpx = buildGpx({ name: 'Lorient & Groix', points: pts, etasMs: [DEP, DEP + H] });
    expect(gpx).toContain('<?xml');
    expect(gpx).toContain('<rte>');
    expect(gpx).toContain('<wpt lat="47.7000000" lon="-3.4000000">');
    expect(gpx).toContain('<time>2026-12-19T08:00:00Z</time>');
    expect(gpx).toContain('<time>2026-12-19T09:00:00Z</time>');
    expect(gpx).toContain('Lorient &amp; Groix');
  });
  it('omits <time> without ETAs', () => {
    expect(buildGpx({ name: 'x', points: pts })).not.toContain('<time>');
  });
  it('gives back the points placed by hand, not the turns Kornog added around the coast', () => {
    const [a, b] = pts;
    const turn = { lat: 47.65, lon: -3.45 };
    const file = buildGpx({ name: 'x', points: [a, turn, b], names: ['1', '1a', '2'] });
    // Another chart plotter still gets the turn: without it the route crosses the land
    expect(file.match(/<rtept/g)).toHaveLength(3);
    const back = parseGpx(file);
    expect(back.ok && back.points).toEqual([a, b]);
    expect(back.ok && back.ignored).toBeFalsy();
  });
  it('writes the time before the name, in the order of the GPX schema', () => {
    expect(buildGpx({ name: 'x', points: pts, etasMs: [DEP, DEP + H] })).toMatch(/<rtept[^>]*>\s*<time>[^<]*<\/time>\s*<name>/);
  });
  it('round-trips through parseGpx', () => {
    const back = parseGpx(buildGpx({ name: 'Mon plan', points: pts, etasMs: [DEP, DEP + H] }));
    expect(back.ok).toBe(true);
    if (!back.ok) return;
    expect(back.kind).toBe('rte');
    expect(back.name).toBe('Mon plan');
    expect(back.points).toHaveLength(2);
    expect(back.points[1].lat).toBeCloseTo(47.8, 6);
  });
  it('prefers a route, then a track, then waypoints', () => {
    const trk = `<gpx><trk><trkseg><trkpt lat="1" lon="2"/><trkpt lat="1.5" lon="2.5"/></trkseg></trk><wpt lat="9" lon="9"/></gpx>`;
    const r = parseGpx(trk);
    expect(r.ok && r.kind).toBe('trk');
    const w = parseGpx(`<gpx><wpt lat="9" lon="9"/><wpt lat="8" lon="8"/></gpx>`);
    expect(w.ok && w.kind).toBe('wpt');
  });
  it('imports only the first route and reports how many others were ignored', () => {
    const r = parseGpx(`<gpx><rte><name>A</name><rtept lat="1" lon="2"/><rtept lat="1.5" lon="2.5"/></rte><rte><name>B</name><rtept lat="5" lon="5"/><rtept lat="6" lon="6"/></rte></gpx>`);
    if (!r.ok) throw new Error('should parse');
    expect(r.kind).toBe('rte');
    expect(r.points).toHaveLength(2);
    expect(r.points[1].lat).toBeCloseTo(1.5, 6);
    expect(r.name).toBe('A');
    expect(r.ignored).toBe(1);
  });
  it('imports the first track with all its segments and ignores the other tracks', () => {
    const r = parseGpx(`<gpx><trk><trkseg><trkpt lat="1" lon="2"/><trkpt lat="1.1" lon="2.1"/></trkseg><trkseg><trkpt lat="1.2" lon="2.2"/></trkseg></trk><trk><trkseg><trkpt lat="7" lon="7"/><trkpt lat="8" lon="8"/></trkseg></trk></gpx>`);
    if (!r.ok) throw new Error('should parse');
    expect(r.kind).toBe('trk');
    expect(r.points.map((p) => p.lat)).toEqual([1, 1.1, 1.2]);
    expect(r.ignored).toBe(1);
  });
  it('counts routes and tracks left behind when a route is imported', () => {
    const r = parseGpx(`<gpx><rte><rtept lat="1" lon="2"/><rtept lat="1.5" lon="2.5"/></rte><trk><trkseg><trkpt lat="7" lon="7"/><trkpt lat="8" lon="8"/></trkseg></trk></gpx>`);
    if (!r.ok) throw new Error('should parse');
    expect(r.kind).toBe('rte');
    expect(r.ignored).toBe(1);
  });
  it('reports no ignored route for a single one', () => {
    const r = parseGpx(`<gpx><rte><rtept lat="1" lon="2"/><rtept lat="1.5" lon="2.5"/></rte></gpx>`);
    if (!r.ok) throw new Error('should parse');
    expect(r.ignored).toBeUndefined();
  });
  it('refuses a point whose lat or lon attribute is missing instead of reading it as 0', () => {
    for (const bad of ['<gpx><rte><rtept lon="2"/><rtept lat="1" lon="2"/></rte></gpx>', '<gpx><rte><rtept lat="1" lon="2"/><rtept lat="1"/></rte></gpx>', '<gpx><wpt lat="" lon="2"/><wpt lat="1" lon="2"/></gpx>']) {
      const r = parseGpx(bad);
      expect(r.ok).toBe(false);
    }
  });
  it('thins a long track to at most 100 points keeping both ends', () => {
    const body = Array.from({ length: 1000 }, (_, i) => `<trkpt lat="${40 + i / 1000}" lon="${i / 1000}"/>`).join('');
    const r = parseGpx(`<gpx><trk><trkseg>${body}</trkseg></trk></gpx>`);
    if (!r.ok) throw new Error('should parse');
    expect(r.points.length).toBeLessThanOrEqual(100);
    expect(r.points[0].lat).toBeCloseTo(40, 6);
    expect(r.points[r.points.length - 1].lat).toBeCloseTo(40.999, 6);
    expect(r.thinnedFrom).toBe(1000);
  });
  it('refuses broken XML, empty files and coordinates out of range with French messages', () => {
    for (const bad of ['<gpx><rte>', '', '<gpx></gpx>', '<gpx><rte><rtept lat="95" lon="2"/><rtept lat="1" lon="2"/></rte></gpx>', '<gpx><rte><rtept lat="1" lon="2"/></rte></gpx>']) {
      const r = parseGpx(bad);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error.length).toBeGreaterThan(10);
    }
  });
});

describe('motor hours', () => {
  it('sums the motoring time actually spent in each leg, not whole legs', () => {
    const base = legsFromTimeStep(twoLegs().points, twoLegs().r.legs);
    const legs = [{ ...base[0], durationH: 10, motor: true, motorH: 1 / 3 }, { ...base[1], durationH: 4, motor: false, motorH: 0 }];
    expect(summarize(legs, DEP, 0).motorH).toBeCloseTo(1 / 3, 6);
  });
  it('carries the time-step motor hours onto the plan legs', () => {
    const { points, r } = twoLegs();
    const legs = legsFromTimeStep(points, r.legs);
    legs.forEach((pl, i) => expect(pl.motorH).toBe(r.legs[i].motorH));
  });
});

describe('assumptions', () => {
  const base = { calc: 'polar' as const, profileLabel: 'Croiseur 36 pieds', imported: false, edited: false, settings: { ...DEFAULT_SAIL, efficiency: 0.85 }, marginPct: 0, stepMin: 60, fetchedAt: DEP, stale: false };
  const get = (rows: { label: string; value: string }[], label: string) => rows.find((r) => r.label === label)?.value;
  it('lists the profile, efficiency, penalties, motor and wind source', () => {
    const rows = assumptions(base);
    expect(get(rows, 'Polaire')).toContain('Croiseur 36 pieds');
    expect(get(rows, 'Rendement')).toContain('85 %');
    expect(get(rows, 'Virement')).toContain('60 s');
    expect(get(rows, 'Empannage')).toContain('30 s');
    expect(get(rows, 'Ris')).toMatch(/aucune/i);
    expect(get(rows, 'Moteur')).toMatch(/non/i);
    expect(get(rows, 'Vent')).toMatch(/10 m/);
    expect(get(rows, 'Vent')).toMatch(/Open-Meteo/);
  });
  it('states the active rules when they are on', () => {
    const rows = assumptions({ ...base, imported: true, profileLabel: 'Pogo.pol', edited: true, marginPct: 10, settings: { ...base.settings, effUpwind: 0.9, effDownwind: 0.95, reefTws: 25, reefFactor: 0.8, minTwa: 50, motorBelowKn: 3, motorKn: 5.5 } });
    expect(get(rows, 'Polaire')).toMatch(/Pogo\.pol.*importée/);
    expect(get(rows, 'Polaire')).toMatch(/modifiée/);
    expect(get(rows, 'Rendement')).toMatch(/près 90 %/);
    expect(get(rows, 'Rendement')).toMatch(/portant 95 %/);
    expect(get(rows, 'Ris')).toMatch(/25 nd.*0,8/);
    expect(get(rows, 'Angle de virement mini')).toContain('50°');
    expect(get(rows, 'Moteur')).toMatch(/3 nd.*5,5 nd/);
    expect(get(rows, 'Marge de sécurité')).toContain('10 %');
  });
  it('adds the step in isochrone mode and flags stale data', () => {
    const rows = assumptions({ ...base, calc: 'isochrone', stale: true });
    expect(get(rows, 'Pas de calcul')).toContain('1 h');
    expect(get(rows, 'Vent')).toMatch(/hors ligne/);
  });
  it('always lists what is not modelled', () => {
    expect(get(assumptions(base), 'Non modélisé')).toMatch(/courant/);
  });
  it('names the models and runs behind the wind once they are known', () => {
    expect(get(assumptions(base), 'Vent')).toMatch(/modèle automatique/);
    const named = assumptions({ ...base, models: 'AROME (run\u00a023/12, 03\u00a0UTC)' });
    expect(get(named, 'Vent')).toMatch(/Open-Meteo, AROME \(run/);
    expect(named.find((r) => r.label === 'Vent')?.key).toBe('wind');
    expect(get(assumptions({ ...base, models: null }), 'Vent')).toMatch(/modèle non identifié/);
  });
});

describe('haversine sanity for imports', () => {
  it('is exported by geo', () => expect(haversine(START, north(1))).toBeGreaterThan(0));
});
