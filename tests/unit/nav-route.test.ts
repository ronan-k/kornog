import { afterEach, describe, expect, it, vi } from 'vitest';
import { lastNavRoute, requestNavigation, setNavigator, setNavRoute, type Navigator } from '../../src/tools/nav';

const A = { lat: 47, lon: -4 };
const B = { lat: 47.5, lon: -3.5 };

describe('navigation asked on the route tool’s points', () => {
  afterEach(() => setNavigator(null));
  it('hands over to the route tool while the coast is not checked', () => {
    const start = vi.fn();
    const wait = vi.fn();
    setNavigator({ start } as unknown as Navigator);
    setNavRoute([A, B], wait);
    expect(requestNavigation(lastNavRoute())).toBe(true);
    expect(wait).toHaveBeenCalledOnce();
    expect(start).not.toHaveBeenCalled();
    // The checked path, or any other list, starts at once
    expect(requestNavigation([A, B])).toBe(true);
    expect(start).toHaveBeenCalledOnce();
    setNavRoute([A, B]);
    requestNavigation(lastNavRoute());
    expect(start).toHaveBeenCalledTimes(2);
  });

  it('hands the plan of the route over with its points', () => {
    const start = vi.fn();
    setNavigator({ start } as unknown as Navigator);
    const plan = { etasMs: [1, 2], trip: null };
    setNavRoute([A, B], undefined, plan);
    requestNavigation(lastNavRoute());
    expect(start).toHaveBeenLastCalledWith([A, B], plan);
    requestNavigation([B, A], null);
    expect(start).toHaveBeenLastCalledWith([B, A], null);
  });
});
