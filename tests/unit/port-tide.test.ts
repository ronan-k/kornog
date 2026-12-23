import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppContext } from '../../src/app';
import { DEFAULT_UNITS } from '../../src/data/units';
import { portAccess, portTide, tideWords } from '../../src/tools/port-tide';
import { accessNode } from '../../src/tools/port-access-view';
import { saveSill } from '../../src/tools/sill';

const paris = (local: string) => Date.parse(`${local}:00+01:00`);
const plain = (s: string | undefined | null) => (s ?? '').replace(/\s/g, ' ');
const RE = { lat: 46.2033, lon: -1.3672, name: 'Saint-Martin-de-Ré' };
const PLYMOUTH = { lat: 50.33, lon: -4.14 };
// La Rochelle-Pallice, 26 December 2026: high 06:09 (6,3 m), low 12:14 (0,8 m), high 18:44 (6,0 m)
const LOW = paris('2026-12-26T12:56');
const HIGH = paris('2026-12-26T18:00');

beforeEach(() => localStorage.clear());

describe('the tide at an end of the route', () => {
  it('the height at that hour and the nearest high or low water', () => {
    expect(plain(tideWords(portTide(RE, LOW)!, DEFAULT_UNITS))).toMatch(/^marée 1,1 m, basse mer 12:14 \(0,8 m\)$/);
    expect(plain(tideWords(portTide(RE, HIGH)!, DEFAULT_UNITS))).toMatch(/^marée 5,\d m, pleine mer 18:44 \(6,0 m\)$/);
  });
  it('is not known away from a port with a tide of its own', () => {
    expect(portTide(PLYMOUTH, LOW)).toBeNull();
    expect(portAccess(PLYMOUTH, LOW, 'arrival', DEFAULT_UNITS)).toBeNull();
  });
});

describe('near low water', () => {
  it('asks to check the way in, and never says that the port is closed', () => {
    const a = portAccess(RE, LOW, 'arrival', DEFAULT_UNITS)!;
    expect(a.kind).toBe('low');
    expect(plain(a.text)).toBe('Arrivée près de la basse mer (12:14, 0,8 m) : vérifiez l’accès au port.');
    expect(plain(portAccess(RE, LOW, 'departure', DEFAULT_UNITS)!.text)).toBe('Départ près de la basse mer (12:14, 0,8 m) : vérifiez la sortie du port.');
  });
  it('about an hour on each side, and nothing outside', () => {
    const low = paris('2026-12-26T12:14');
    for (const min of [-55, 0, 55]) expect(portAccess(RE, low + min * 60_000, 'arrival', DEFAULT_UNITS), `${min}`).not.toBeNull();
    for (const min of [-120, 120, 300]) expect(portAccess(RE, low + min * 60_000, 'arrival', DEFAULT_UNITS), `${min}`).toBeNull();
  });
  it('says nothing at neaps where the sea moves by less than a boat’s draught', () => {
    // Saint-Jean-de-Luz, neap tides of 17 December 2026
    const day = paris('2026-12-17T00:00');
    for (let h = 0; h < 24; h++) expect(portAccess({ lat: 43.395, lon: -1.682 }, day + h * 3_600_000, 'arrival', DEFAULT_UNITS), `${h}`).toBeNull();
  });
});

describe('with the sill the sailor typed for this port', () => {
  it('says that the boat does not pass at that hour, and from when it does', () => {
    saveSill(46.2036, -1.3669, { sill: 1.5, draught: 1.8, margin: 0.5 });
    const a = portAccess(RE, LOW, 'arrival', DEFAULT_UNITS)!;
    expect(a.kind).toBe('shut');
    expect(plain(a.text)).toMatch(/^Arrivée à 12:56 : pas assez d’eau sur le seuil que vous avez saisi\. Vous passez de 1[56]:\d\d à 2\d:\d\d\.$/);
  });
  it('and that it passes near high water', () => {
    saveSill(RE.lat, RE.lon, { sill: 1.5, draught: 1.8, margin: 0.5 });
    const a = portAccess(RE, HIGH, 'arrival', DEFAULT_UNITS)!;
    expect(a.kind).toBe('open');
    expect(plain(a.text)).toMatch(/^Arrivée à 18:00 : assez d’eau sur le seuil que vous avez saisi, de 1[56]:\d\d à 2\d:\d\d\.$/);
  });
  it('a sill never too shallow silences the warning of low water', () => {
    saveSill(RE.lat, RE.lon, { sill: -5, draught: 1.8, margin: 0.5 });
    expect(portAccess(RE, LOW, 'arrival', DEFAULT_UNITS)!.kind).toBe('open');
  });
  it('a sill typed elsewhere in the port may be that of another basin: said, and never « enough water »', () => {
    // 0.6 km away
    saveSill(RE.lat + 0.0054, RE.lon, { sill: 1.5, draught: 1.8, margin: 0.5 });
    const open = portAccess(RE, HIGH, 'arrival', DEFAULT_UNITS)!;
    expect(open.kind).toBe('check');
    expect(plain(open.text)).toMatch(/^Arrivée à 18:00 : assez d’eau sur le seuil saisi à 600 m d’ici, de 1[56]:\d\d à 2\d:\d\d\. Vérifiez que c’est celui de votre bassin\.$/);
    expect(plain(open.short)).toBe('seuil saisi à 600 m : à vérifier');
    const shut = portAccess(RE, LOW, 'arrival', DEFAULT_UNITS)!;
    expect(shut.kind).toBe('shut');
    expect(plain(shut.text)).toMatch(/pas assez d’eau sur le seuil saisi à 600 m d’ici\. Vous passez de .*\. Vérifiez que c’est celui de votre bassin\.$/);
  });
  it('the sill of another port is not used', () => {
    saveSill(46.159, -1.151, { sill: 1.5, draught: 1.8, margin: 0.5 });
    expect(portAccess(RE, LOW, 'arrival', DEFAULT_UNITS)!.kind).toBe('low');
  });
});

it('the line opens the sill calculator of that port', () => {
  const update = vi.fn();
  const node = accessNode({ store: { update } } as unknown as AppContext, RE, portAccess(RE, LOW, 'arrival', DEFAULT_UNITS)!);
  expect(node.querySelector('.icon')).not.toBeNull();
  node.querySelector('button')!.click();
  expect(update).toHaveBeenCalledWith({ point: { lat: RE.lat, lon: RE.lon, name: RE.name, tab: 'sea' } });
});
