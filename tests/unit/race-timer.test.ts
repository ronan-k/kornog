import { describe, expect, it } from 'vitest';
import { addMinutes, dueSignals, elapsedMs, formatClock, idleTimer, nextOfficial, remainingMs, startTimer, syncTarget, syncTimer } from '../../src/race/timer';

const T0 = Date.UTC(2026, 6, 14, 12, 0, 0);

describe('race timer', () => {
  it('counts down from the warning signal of each sequence', () => {
    expect(remainingMs(startTimer('5410', 5, T0), T0)).toBe(300_000);
    expect(remainingMs(startTimer('3210', 5, T0), T0)).toBe(180_000);
    expect(remainingMs(startTimer('free', 7, T0), T0)).toBe(420_000);
    expect(remainingMs(idleTimer('5410', 5), T0)).toBeNull();
  });

  it('is right after the page slept: only the clock counts, not the ticks', () => {
    const t = startTimer('5410', 5, T0);
    // One tick at 4:59, then the phone sleeps for 3 min 20 s
    dueSignals(t, T0, T0 + 1000);
    expect(remainingMs(t, T0 + 201_000)).toBe(99_000);
    expect(elapsedMs(t, T0 + 312_000)).toBe(12_000);
  });

  it('syncs to the nearest minute, and says which', () => {
    const t = startTimer('5410', 5, T0);
    // 4:12 left -> 4:00; 3:35 left -> 4:00; 3:25 left -> 3:00
    expect(syncTarget(t, T0 + 48_000)).toBe(4);
    expect(remainingMs(syncTimer(t, T0 + 48_000), T0 + 48_000)).toBe(240_000);
    expect(remainingMs(syncTimer(t, T0 + 85_000), T0 + 85_000)).toBe(240_000);
    expect(remainingMs(syncTimer(t, T0 + 95_000), T0 + 95_000)).toBe(180_000);
    // After the gun there is nothing left to sync
    expect(syncTarget(t, T0 + 301_000)).toBeNull();
    expect(syncTimer(t, T0 + 301_000)).toEqual(t);
  });

  it('gives each official signal once, the one-minute signal long', () => {
    const t = startTimer('5410', 5, T0);
    expect(dueSignals(t, T0 - 1, T0)).toMatchObject([{ atS: 300, kind: 'signal' }]);
    expect(dueSignals(t, T0 + 59_900, T0 + 60_100)).toMatchObject([{ atS: 240, kind: 'signal' }]);
    expect(dueSignals(t, T0 + 60_100, T0 + 60_300)).toEqual([]);
    expect(dueSignals(t, T0 + 239_900, T0 + 240_100)).toMatchObject([{ atS: 60, kind: 'long' }]);
    expect(dueSignals(t, T0 + 299_900, T0 + 300_100)).toMatchObject([{ atS: 0, kind: 'gun' }]);
  });

  it('does not sound late signals after a sleep', () => {
    const t = startTimer('5410', 5, T0);
    // Slept from 4:30 to 3:50: the four-minute signal is 10 s old
    expect(dueSignals(t, T0 + 30_000, T0 + 70_000)).toEqual([]);
    // Slept across it but awake 1 s after: still useful
    expect(dueSignals(t, T0 + 30_000, T0 + 61_000)).toMatchObject([{ atS: 240 }]);
  });

  it('adds helper beeps at 30, 20, 10 and each of the last 5 seconds', () => {
    const t = startTimer('3210', 5, T0);
    const ticks: number[] = [];
    for (let ms = 100; ms < 180_000; ms += 100) for (const s of dueSignals(t, T0 + ms - 100, T0 + ms)) if (s.kind === 'tick') ticks.push(s.atS);
    expect(ticks).toEqual([30, 20, 10, 5, 4, 3, 2, 1]);
  });

  it('names the next official signal', () => {
    const t = startTimer('5410', 5, T0);
    expect(nextOfficial(t, T0 + 30_000)).toMatchObject({ atS: 240, inS: 30 });
    expect(nextOfficial(t, T0 + 299_000)).toMatchObject({ atS: 0, inS: 1 });
    expect(nextOfficial(t, T0 + 301_000)).toBeNull();
  });

  it('shifts by a whole minute, never past the gun', () => {
    const t = startTimer('5410', 5, T0);
    expect(remainingMs(addMinutes(t, 1, T0), T0)).toBe(360_000);
    expect(remainingMs(addMinutes(t, -1, T0), T0)).toBe(240_000);
    expect(addMinutes(t, -1, T0 + 270_000)).toEqual(t);
  });

  it('writes the clock the way a sailor reads it', () => {
    expect(formatClock(300_000)).toBe('5:00');
    // Counting down, 4:59.2 is still « 5:00 »: it turns to 0:00 exactly at the gun
    expect(formatClock(299_200)).toBe('5:00');
    expect(formatClock(900)).toBe('0:01');
    expect(formatClock(0)).toBe('0:00');
    expect(formatClock(-12_300)).toBe('+0:12');
    expect(formatClock(-3_723_000)).toBe('+1:02:03');
  });
});
