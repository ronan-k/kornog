import { describe, expect, it } from 'vitest';
import { LoadGate, LOAD_PRIORITY } from '../../src/layers/load-priority';

const tick = () => new Promise<void>((r) => setTimeout(r, 0));

describe('LoadGate', () => {
  it('lets a task through at once when nothing more urgent is loading', async () => {
    const gate = new LoadGate();
    let passed = false;
    void gate.wait(LOAD_PRIORITY.field).then(() => (passed = true));
    await tick();
    expect(passed).toBe(true);
  });

  it('holds the field until the wind has landed', async () => {
    const gate = new LoadGate();
    const done = gate.start(LOAD_PRIORITY.wind);
    const order: string[] = [];
    const field = gate.wait(LOAD_PRIORITY.field).then(() => order.push('field'));
    await tick();
    expect(order).toEqual([]);
    order.push('wind');
    done();
    await field;
    expect(order).toEqual(['wind', 'field']);
  });

  it('orders wind, then field, then isolines, then prefetch whatever order they ask in', async () => {
    const gate = new LoadGate();
    const order: string[] = [];
    const endWind = gate.start(LOAD_PRIORITY.wind);
    const endField = gate.start(LOAD_PRIORITY.field);
    const endIso = gate.start(LOAD_PRIORITY.isolines);
    const run = (name: string, p: number, end: () => void) =>
      gate.wait(p).then(() => {
        order.push(name);
        end();
      });
    const all = Promise.all([run('prefetch', LOAD_PRIORITY.prefetch, () => undefined), run('isolines', LOAD_PRIORITY.isolines, endIso), run('field', LOAD_PRIORITY.field, endField), run('wind', LOAD_PRIORITY.wind, endWind)]);
    await all;
    expect(order).toEqual(['wind', 'field', 'isolines', 'prefetch']);
  });

  it('a task of the same priority never waits for its peers', async () => {
    const gate = new LoadGate();
    gate.start(LOAD_PRIORITY.field);
    let passed = false;
    void gate.wait(LOAD_PRIORITY.field).then(() => (passed = true));
    await tick();
    expect(passed).toBe(true);
  });

  it('releasing twice is harmless and a failed wind load still frees the others', async () => {
    const gate = new LoadGate();
    const done = gate.start(LOAD_PRIORITY.wind);
    let passed = false;
    void gate.wait(LOAD_PRIORITY.field).then(() => (passed = true));
    done();
    done();
    await tick();
    expect(passed).toBe(true);
    expect(gate.pending(LOAD_PRIORITY.field)).toBe(0);
  });

  it('a wait gives up after a timeout so a stuck wind load cannot freeze the map', async () => {
    const gate = new LoadGate({ maxWaitMs: 20 });
    gate.start(LOAD_PRIORITY.wind);
    const t0 = Date.now();
    await gate.wait(LOAD_PRIORITY.field);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(15);
  });
});

describe('planLoads', () => {
  it('sorts a list of load jobs by priority, keeping the request order inside a priority', async () => {
    const { planLoads } = await import('../../src/layers/load-priority');
    const jobs = [
      { id: 'iso', priority: LOAD_PRIORITY.isolines },
      { id: 'next-field', priority: LOAD_PRIORITY.prefetch },
      { id: 'field', priority: LOAD_PRIORITY.field },
      { id: 'wind', priority: LOAD_PRIORITY.wind },
      { id: 'next-wind', priority: LOAD_PRIORITY.prefetch }
    ];
    expect(planLoads(jobs).map((j) => j.id)).toEqual(['wind', 'field', 'iso', 'next-field', 'next-wind']);
  });
});
