import { describe, expect, it } from 'vitest';
import { createAboutDialog } from '../../src/ui/dialogs';

it('says what the chart and the forecasts are worth, and where the depths come from', () => {
  const text = createAboutDialog().textContent!;
  expect(text).toContain('Jusqu’où s’y fier');
  expect(text).toMatch(/pas une carte marine officielle/);
  expect(text).toMatch(/plus basse mer astronomique/);
  expect(text).toMatch(/EMODnet Bathymetry Consortium/);
  expect(text).toMatch(/bulletin/);
});

describe('data kept with the site', () => {
  it('the marks taken from OpenStreetMap are credited with their licence and date', () => {
    const item = [...createAboutDialog().querySelectorAll('li')].find((li) => /ODbL/.test(li.textContent!))!;
    expect(item.textContent).toContain('contributeurs OpenStreetMap, extraits par Kornog en décembre 2026');
    expect(item.querySelector('a[href="https://opendatacommons.org/licenses/odbl/1-0/"]')).not.toBeNull();
  });
});

it('credits the measured wind and level, and says what the request carries', () => {
  const dialog = createAboutDialog();
  const text = dialog.textContent!;
  expect(dialog.querySelector('a[href="https://openwindmap.org"]')).not.toBeNull();
  expect(dialog.querySelector('a[href="https://winds.mobi"]')).not.toBeNull();
  expect(text).toMatch(/FFVL/);
  expect(text).toMatch(/REFMAR/);
  expect(text).toMatch(/10 km/);
});
