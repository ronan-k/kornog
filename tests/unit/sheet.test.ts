import { describe, expect, it } from 'vitest';
import { SNAP_FRACTIONS, cycleSnap, settleSnap } from '../../src/ui/sheet';

describe('bottom sheet snap points', () => {
  it('settles on the nearest of peek, half and full', () => {
    const vh = 800;
    expect(settleSnap(SNAP_FRACTIONS.peek * vh + 10, vh, 0)).toBe('peek');
    expect(settleSnap(0.5 * vh, vh, 0)).toBe('half');
    expect(settleSnap(0.9 * vh, vh, 0)).toBe('full');
  });
  it('a fast flick up goes one snap higher, a fast flick down one lower', () => {
    const vh = 800;
    expect(settleSnap(0.5 * vh, vh, -2)).toBe('full');
    expect(settleSnap(0.5 * vh, vh, 2)).toBe('peek');
  });
  it('cycles peek, half, full then back to peek', () => {
    expect(cycleSnap('peek')).toBe('half');
    expect(cycleSnap('half')).toBe('full');
    expect(cycleSnap('full')).toBe('peek');
  });
});
