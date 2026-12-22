import { expect, it } from 'vitest';
import { createAboutDialog } from '../../src/ui/dialogs';

it('says what the chart and the forecasts are worth, and where the depths come from', () => {
  const text = createAboutDialog().textContent!;
  expect(text).toContain('Jusqu’où s’y fier');
  expect(text).toMatch(/pas une carte marine officielle/);
  expect(text).toMatch(/plus basse mer astronomique/);
  expect(text).toMatch(/EMODnet Bathymetry Consortium/);
  expect(text).toMatch(/bulletin/);
});
