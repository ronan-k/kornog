import { describe, expect, it } from 'vitest';
import { decodeRoute, encodeRoute } from '../../src/state/route-link';
import { decodeState, encodeState } from '../../src/state/url';
import { DEFAULT_STATE } from '../../src/state/store';

const A = { lat: 47.58734, lon: -3.02856, name: 'La Trinité-sur-Mer' };
const B = { lat: 47.3471, lon: -3.1534, name: 'Le Palais' };

describe('a route in the address', () => {
  it('keeps the places, their names, the departure and the choice', () => {
    const text = encodeRoute({ points: [A, B], departure: '2026-12-24T09:00:00.000Z', choice: 'fast' });
    expect(decodeRoute(text)).toEqual({ points: [{ ...A, lat: 47.5873, lon: -3.0286 }, B], departure: '2026-12-24T09:00:00.000Z', choice: 'fast' });
    expect(text.length).toBeLessThan(100);
  });
  it('survives names with separators and points without a name', () => {
    const r = decodeRoute(encodeRoute({ points: [{ ...A, name: 'Port ; d’Étel, quai @ nord' }, { lat: 1, lon: 2 }] }))!;
    expect(r.points[0]).toMatchObject({ name: 'Port d’Étel, quai nord' });
    expect(r.points[1]).toEqual({ lat: 1, lon: 2 });
  });
  it('carries the boat it was computed for, where the versions before read the same route without it', () => {
    const at = encodeRoute({ points: [A, B], departure: '2026-12-24T09:00:00.000Z', choice: 'fast', boat: 'orc:jboatsj80' });
    expect(at).toMatch(/@2026-12-24T09:00Z@orc:jboatsj80!rapide$/);
    expect(decodeRoute(at)).toMatchObject({ departure: '2026-12-24T09:00:00.000Z', choice: 'fast', boat: 'orc:jboatsj80' });
    const now = encodeRoute({ points: [A, B], boat: 'croiseur-36' });
    expect(decodeRoute(now)).toEqual({ points: decodeRoute(encodeRoute({ points: [A, B] }))!.points, boat: 'croiseur-36' });
    // How the versions before cut it: places, then departure, the rest ignored
    const [, dep] = at.replace('!rapide', '').split('@');
    expect(new Date(dep).toISOString()).toBe('2026-12-24T09:00:00.000Z');
    expect(now.split('@')[1]).toBe('');
    expect(decodeRoute('1,1;2,2@@<b>x</b>')).toEqual({ points: [{ lat: 1, lon: 1 }, { lat: 2, lon: 2 }] });
  });
  it('never writes the position of the sailor', () => {
    const text = encodeRoute({ points: [{ lat: 47.1234, lon: -3.5678, name: 'Ma position', here: true }, B] });
    expect(text).not.toContain('47.12');
    expect(decodeRoute(text)!.points[0]).toEqual({ here: true });
  });
  it('refuses what is not a route', () => {
    for (const bad of ['', 'x', '91,0;1,1', '1,1', 'ici', '1,1;', ';1,1']) expect(decodeRoute(bad)).toBeNull();
    expect(decodeRoute(Array.from({ length: 101 }, () => '1,1').join(';'))).toBeNull();
    // A departure that cannot be read costs the departure, not the route
    expect(decodeRoute('1,1;2,2@hier')).toEqual({ points: [{ lat: 1, lon: 1 }, { lat: 2, lon: 2 }] });
  });
  it('travels with the rest of the view', () => {
    const q = encodeState({ ...DEFAULT_STATE, route: { points: [A, B] } });
    expect(q).toContain('trajet=');
    expect(decodeState(q).state.route!.points[1]).toEqual(B);
    expect(encodeState(DEFAULT_STATE)).not.toContain('trajet');
    expect(decodeState('trajet=n%27importe').invalid).toEqual(['trajet']);
  });
});
