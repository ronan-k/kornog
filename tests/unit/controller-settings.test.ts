import { describe, expect, it } from 'vitest';
import { settingsReload } from '../../src/layers/controller';

describe('settingsReload', () => {
  const base = { dark: false, palette: 'default' } as const;

  it('does not reload for unrelated settings changes', () => {
    expect(settingsReload(base, { ...base }, 'a')).toBe(false);
    expect(settingsReload(base, { ...base }, 'b')).toBe(false);
  });

  it('reloads when the palette changed', () => {
    expect(settingsReload(base, { ...base, palette: 'colour-blind' }, 'a')).toBe(true);
  });

  it('on dark change, side A waits for the basemap swap and side B reloads itself', () => {
    expect(settingsReload(base, { ...base, dark: true }, 'a')).toBe(false);
    expect(settingsReload(base, { ...base, dark: true }, 'b')).toBe(true);
  });
});
