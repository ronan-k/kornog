import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_UNITS } from '../../src/data/units';
import { placeTides } from '../../src/data/tides';
import { approxClock, slackSentence, streamSentence, tideList, tideNotes } from '../../src/panels/tide-view';

const NOW = Date.parse('2026-12-25T00:00:00+01:00') / 1000;
const H = 3600;
const TZ = 'Europe/Paris';
const time = Array.from({ length: 24 * 15 }, (_, i) => NOW + i * H);
const wave = (metres: number) => time.map((t) => metres * Math.cos((2 * Math.PI * (t - NOW)) / (12.42 * H)));
const text = (el: Element) => (el.textContent ?? '').replace(/\s+/g, ' ');

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW * 1000);
});
afterEach(() => vi.useRealTimers());

describe('tide in words', () => {
  it('rounds a computed time to five minutes: it is not worth more', () => {
    expect(approxClock(Date.parse('2026-12-25T05:33:10+01:00') / 1000, TZ)).toBe('05:35');
    expect(approxClock(Date.parse('2026-12-25T23:58:00+01:00') / 1000, TZ)).toBe('00:00');
  });

  it('lists high waters with an approximate coefficient, low waters without', () => {
    const brest = { lat: 48.383, lon: -4.495 };
    const tides = placeTides(brest.lat, brest.lon, time, null, NOW, NOW + 24 * H);
    const items = [...tideList(tides, brest, TZ, DEFAULT_UNITS)!.querySelectorAll('li')].map(text);
    expect(items[0]).toMatch(/^Pleine mer.*vers 05:3[05].*7,3 m.*coef\. env\. 9[5-9]/);
    expect(items[1]).toMatch(/^Basse mer.*vers 1[12]:.*(0,9|1,0) m$/);
  });

  it('names the reference of the heights and the error of the times', () => {
    const port = tideNotes(placeTides(48.383, -4.495, time, null, NOW, NOW + 24 * H));
    expect(port).toContain('zéro des cartes');
    expect(port).toContain('10 min');
    const model = tideNotes(placeTides(48.82, -3.45, time, wave(3), NOW, NOW + 24 * H));
    expect(model).toContain('niveau moyen');
    expect(model).toContain('pas au-dessus du zéro des cartes');
    expect(model).toContain('demi-heure');
  });

  it('says that a Mediterranean tide hardly counts, and why a gulf has none', () => {
    expect(tideNotes(placeTides(43.28, 5.35, time, wave(0.1), NOW, NOW + 24 * H))).toMatch(/vent et la pression/);
    const gulf = placeTides(47.638, -2.76, time, wave(2), NOW, NOW + 24 * H);
    expect(tideNotes(gulf)).toMatch(/Morbihan/);
    expect(tideList(gulf, { lat: 47.638, lon: -2.76 }, TZ, DEFAULT_UNITS)).toBeNull();
  });
});

describe('stream in words', () => {
  it('gives the strongest of the next day near a narrows, with its hour', () => {
    expect(streamSentence(48.383, -4.495, NOW, TZ, DEFAULT_UNITS)).toMatch(/^Goulet de Brest : courant jusqu’à [34],\d nd vers \d\d:\d0, au plus fort du passage\.$/);
  });
  it('names the day when it is tomorrow', () => {
    const evening = Date.parse('2026-12-22T13:00:00+01:00') / 1000;
    expect(streamSentence(48.383, -4.495, evening, TZ, DEFAULT_UNITS)).toMatch(/nd mer\. 23 vers/);
  });
  it('warns without a figure where the atlas has none, and is silent in the open', () => {
    expect(streamSentence(47.55, -2.91, NOW, TZ, DEFAULT_UNITS)).toMatch(/Morbihan : courant fort, .*pas de chiffre/);
    expect(streamSentence(46, -6, NOW, TZ, DEFAULT_UNITS)).toBeNull();
  });
});

describe('a place that borrows the tide of a port nearby', () => {
  // Camaret on 23 Dec 2026, published: high water 16:07, 6.38 m. Brest: 16:19, 6.86 m
  const from = Date.UTC(2026, 11, 23, 12) / 1000;
  const tides = placeTides(48.277, -4.596, [], null, from, from + 12 * 3600);
  it('states an error that covers what is published there', () => {
    const note = tideNotes(tides);
    expect(note).toContain('à Brest, pas ici');
    const [, minutes] = /heures à (\d+) min près/.exec(note)!;
    const [, cm] = /à (\d+) cm près/.exec(note)!;
    expect(Number(minutes)).toBeGreaterThanOrEqual(22);
    expect(Number(cm)).toBeGreaterThanOrEqual(50);
  });
  it('keeps the tighter figures at the port itself', () => {
    const note = tideNotes(placeTides(48.383, -4.495, [], null, from, from + 12 * 3600));
    expect(note).toContain('à 30 cm près');
    expect(note).not.toContain('pas ici');
  });
});

describe('slack in words', () => {
  it('says when the stream is weakest, for the hours ahead', () => {
    const now = Date.UTC(2026, 11, 23, 5) / 1000;
    expect(slackSentence(48.04, -4.75, now, 'Europe/Paris', DEFAULT_UNITS)).toMatch(/^Au plus faible vers (08:[45]|09:[0-2])\d \(\d,\d .+\), 15:[1-4]\d/);
    expect(slackSentence(47, -6, now, 'Europe/Paris', DEFAULT_UNITS)).toBeNull();
  });
});
