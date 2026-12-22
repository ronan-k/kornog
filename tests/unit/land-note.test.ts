import { describe, expect, it, vi } from 'vitest';
import { createLandNote } from '../../src/panels/land-note';

const text = (el: Element) => (el.textContent ?? '').replace(/\s+/g, ' ');
const show = async (search: Parameters<typeof createLandNote>[1]) => {
  const open = vi.fn();
  const el = createLandNote({ lat: 48.39, lon: -4.49 }, search, open);
  await new Promise((r) => setTimeout(r));
  return { el, open };
};

describe('place on land', () => {
  it('says so, and offers the water nearby', async () => {
    const { el, open } = await show(async () => ({ land: true, sea: { lat: 48.36, lon: -4.5, km: 3 } }));
    expect(el.hidden).toBe(false);
    expect(text(el)).toMatch(/Prévision à terre : souvent moins de vent.*Voir en mer/);
    el.querySelector('button')!.click();
    expect(el.querySelector('button')!.textContent).toContain('à 3 km');
    expect(open).toHaveBeenCalledWith({ lat: 48.36, lon: -4.5 });
  });
  it('has no button far from the water', async () => {
    const { el } = await show(async () => ({ land: true, sea: null }));
    expect(text(el)).toBe('Prévision à terre.');
    expect(el.querySelector('button')).toBeNull();
  });
  it('stays silent on the water, and when the coast cannot be read', async () => {
    expect((await show(async () => ({ land: false }))).el.hidden).toBe(true);
    expect((await show(async () => null)).el.hidden).toBe(true);
    expect((await show(async () => Promise.reject(new Error('offline')))).el.hidden).toBe(true);
  });
});
