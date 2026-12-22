/** Units as a layer needs them: a current is a speed, but not one to round or name like the wind. */
import { LOCALE } from '../i18n';
import { convert, formatNumber, type UnitPrefs } from '../data/units';
import type { LayerDef } from '../layers/registry';

const tenths = new Intl.NumberFormat(LOCALE, { minimumFractionDigits: 1, maximumFractionDigits: 1 });

export function layerPrefs(layer: LayerDef, prefs: UnitPrefs): UnitPrefs {
  return layer.id === 'currents' && prefs.speed === 'bft' ? { ...prefs, speed: 'kt' } : prefs;
}

export function layerNumber(layer: LayerDef, value: number, prefs: UnitPrefs): string {
  const p = layerPrefs(layer, prefs);
  return layer.id === 'currents' ? tenths.format(convert(value, layer.unit, p)) : formatNumber(value, layer.unit, p);
}
