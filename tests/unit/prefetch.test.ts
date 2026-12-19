import { describe, expect, it, vi } from 'vitest';
import { LOAD_PRIORITY, LoadGate } from '../../src/layers/load-priority';
import { prefetchAllowed, StepPrefetcher, type PrefetchFile, type PrefetchTarget } from '../../src/layers/prefetch';

const target = (key: string, files = 1): PrefetchTarget => ({ key, files: Array.from({ length: files }, (_, i) => ({ url: `https://x/${key}-${i}.om`, variable: 'v' })) });
const tick = () => new Promise<void>((r) => setTimeout(r, 0));

function make(over: Partial<ConstructorParameters<typeof StepPrefetcher>[0]> = {}) {
  const warmed: string[] = [];
  const gate = new LoadGate();
  const p = new StepPrefetcher({
    warm: async (f: PrefetchFile) => void warmed.push(f.url),
    gate,
    allowed: () => true,
    settle: async () => undefined,
    ...over
  });
  return { p, warmed, gate };
}

describe('StepPrefetcher', () => {
  it('warms the targets in order, every file of a step', async () => {
    const { p, warmed } = make();
    await p.run([target('a', 2), target('b')]);
    expect(warmed).toEqual(['https://x/a-0.om', 'https://x/a-1.om', 'https://x/b-0.om']);
    expect(p.warmed).toEqual(['a', 'b']);
  });

  it('does not fetch a step twice, and keeps at most `budget` steps in its ledger', async () => {
    const { p, warmed } = make({ budget: 2 });
    await p.run([target('a'), target('b'), target('c')]);
    expect(p.warmed).toEqual(['b', 'c']);
    warmed.length = 0;
    await p.run([target('c')]);
    expect(warmed).toEqual([]);
  });

  it('runs nothing when not allowed (hidden tab, data saver, 2G)', async () => {
    const { p, warmed } = make({ allowed: () => false });
    await p.run([target('a')]);
    expect(warmed).toEqual([]);
  });

  it('waits for more urgent loads before starting, and shows up as a prefetch load meanwhile', async () => {
    const { p, warmed, gate } = make();
    const endWind = gate.start(LOAD_PRIORITY.wind);
    const run = p.run([target('a')]);
    await tick();
    expect(warmed).toEqual([]);
    endWind();
    await run;
    expect(warmed).toHaveLength(1);
    expect(gate.pending(LOAD_PRIORITY.prefetch + 1)).toBe(0);
  });

  it('a new run cancels the one in flight, aborting its read', async () => {
    const signals: AbortSignal[] = [];
    let release!: () => void;
    const { p, warmed } = make({
      warm: (f, signal) => {
        signals.push(signal);
        warmed.push(f.url);
        return new Promise<void>((resolve, reject) => {
          release = resolve;
          signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
        });
      }
    });
    const first = p.run([target('a'), target('b')]);
    await tick();
    p.cancel();
    await first;
    expect(signals[0].aborted).toBe(true);
    expect(p.warmed).toEqual([]);
    expect(warmed).toEqual(['https://x/a-0.om']);
    release?.();
  });

  it('a failed step is skipped, not remembered, and the run goes on', async () => {
    const warn = vi.fn();
    const { p } = make({
      warm: async (f) => {
        if (f.url.includes('bad')) throw new Error('503');
      },
      warn
    });
    await p.run([target('bad'), target('ok')]);
    expect(p.warmed).toEqual(['ok']);
    expect(warn).toHaveBeenCalledOnce();
  });
});

describe('StepPrefetcher re-planning', () => {
  it('lets the step in flight finish when the new plan still wants it, and aborts it otherwise', async () => {
    const aborted: string[] = [];
    const releases: Record<string, () => void> = {};
    const { p, warmed } = make({
      warm: (f, signal) => {
        warmed.push(f.url);
        return new Promise<void>((resolve, reject) => {
          releases[f.url] = resolve;
          signal.addEventListener('abort', () => {
            aborted.push(f.url);
            reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
          });
        });
      }
    });
    const first = p.run([target('a'), target('b')]);
    await tick();
    void p.run([target('a'), target('c')]);
    await tick();
    expect(aborted).toEqual([]);
    releases['https://x/a-0.om']();
    await tick();
    await tick();
    expect(warmed).toEqual(['https://x/a-0.om', 'https://x/c-0.om']);
    void p.run([target('d')]);
    await tick();
    expect(aborted).toEqual(['https://x/c-0.om']);
    releases['https://x/d-0.om']?.();
    await tick();
    releases['https://x/d-0.om']?.();
    await first;
    expect(p.warmed).toEqual(['a', 'd']);
  });
});

describe('prefetchAllowed', () => {
  const visible = { visibilityState: 'visible' };
  it('allows a normal connection', () => {
    expect(prefetchAllowed({}, visible)).toBe(true);
    expect(prefetchAllowed({ connection: { effectiveType: '4g' } }, visible)).toBe(true);
  });
  it('refuses a hidden tab, Save-Data and 2G-class links', () => {
    expect(prefetchAllowed({}, { visibilityState: 'hidden' })).toBe(false);
    expect(prefetchAllowed({ connection: { saveData: true } }, visible)).toBe(false);
    expect(prefetchAllowed({ connection: { effectiveType: '2g' } }, visible)).toBe(false);
    expect(prefetchAllowed({ connection: { effectiveType: 'slow-2g' } }, visible)).toBe(false);
  });
});
