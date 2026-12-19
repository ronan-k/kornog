import { describe, expect, it } from 'vitest';
import { RunResolver } from '../../src/data/runs';

const json = (body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
const meta = (ref: string) => ({ completed: true, reference_time: ref, valid_times: [ref, ref.replace('T00', 'T03')], variables: ['temperature_2m'] });

describe('RunResolver.onAccepted', () => {
  async function setup() {
    let doc = meta('2026-12-19T00:00:00Z');
    const r = new RunResolver(() => json(doc));
    await r.resolve('d');
    doc = meta('2026-12-19T12:00:00Z');
    await r.poll(['d']);
    return r;
  }

  it('tells every listener which domains switched to a newer run', async () => {
    const r = await setup();
    const a: string[][] = [];
    const b: string[][] = [];
    r.onAccepted((d) => a.push(d));
    r.onAccepted((d) => b.push(d));
    r.acceptPending(['d', 'other']);
    expect(a).toEqual([['d']]);
    expect(b).toEqual([['d']]);
  });

  it('stays silent when nothing was pending, and unsubscribes', async () => {
    const r = await setup();
    const seen: string[][] = [];
    const off = r.onAccepted((d) => seen.push(d));
    r.acceptPending(['unknown']);
    expect(seen).toEqual([]);
    off();
    r.acceptPending(['d']);
    expect(seen).toEqual([]);
  });
});
