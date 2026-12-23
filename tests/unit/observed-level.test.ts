// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { createObservedLevel } from '../../src/panels/observed-level';
import type { AppContext } from '../../src/app';
import type { GaugeReading } from '../../src/data/tide-gauges';
import { DEFAULT_UNITS } from '../../src/data/units';

const NOW = Date.parse('2026-12-23T09:00:00Z') / 1000;
const ctx = { settings: { get: () => ({ units: DEFAULT_UNITS }) }, connectivity: { state: 'online', browserOffline: false } } as unknown as AppContext;
const reading = (level: number, over: Partial<GaugeReading> = {}): GaugeReading => ({ gauge: { id: '3', name: 'Brest', lat: 48.3829, lon: -4.4948 }, km: 1.2, levels: [{ time: NOW - 300, level }], last: { time: NOW - 300, level }, ...over });
const settle = () => new Promise((r) => setTimeout(r, 0));

async function block(value: GaugeReading | null | Error, predicted: number | null = 2) {
  const near = vi.fn(async () => {
    if (value instanceof Error) throw value;
    return value;
  });
  const el = createObservedLevel(ctx, { lat: 48.38, lon: -4.49 }, { client: { near }, predicted: () => predicted, clock: () => NOW * 1000 });
  document.body.replaceChildren(el);
  await settle();
  return { el, text: el.textContent!.replace(/\s+/g, ' ') };
}

describe('the « Niveau observé » block', () => {
  it('gives the level, the gauge, its age and the difference with the predicted tide', async () => {
    const { el, text } = await block(reading(2.42));
    expect(el.hidden).toBe(false);
    expect(text).toContain('Niveau observé');
    expect(text).toContain('2,42 m');
    expect(text).toContain('Brest');
    expect(text).toContain('il y a 5 min');
    expect(text).toContain('09:55');
    expect(text).toContain('+0,42 m');
    expect(text).toContain('plus haut que la marée calculée');
  });

  it('does not make a surge of a difference within the accuracy of the computed tide', async () => {
    const { text } = await block(reading(2.1));
    expect(text).toContain('+0,10 m');
    expect(text).toContain('marge du calcul');
  });

  it('does not call an absurd difference a surge', async () => {
    const { text } = await block(reading(5.5));
    expect(text).toContain('écart anormal');
    expect(text).not.toContain('surcote');
  });

  it('gives the level alone where the harbour has no constants', async () => {
    const { text } = await block(reading(2.1), null);
    expect(text).toContain('2,10 m');
    expect(text).not.toContain('calculée');
  });

  it('is absent away from a gauge, and when the service fails', async () => {
    expect((await block(null)).el.hidden).toBe(true);
    expect((await block(new Error('down'))).el.hidden).toBe(true);
  });
});
