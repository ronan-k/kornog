/**
 * Colour legend for the shown layer: the palette as a bar with values in the user's units, plus
 * which model and grid the colours come from. Clicking the unit cycles through the units of that
 * kind, as a shortcut to the settings.
 */
import { L } from '../i18n';
import type { AppContext } from '../app';
import { formatNumber, unitLabel, type UnitKind, type UnitPrefs } from '../data/units';
import type { MapStatus, WeatherController } from '../layers/controller';
import { paletteStops, rgba } from '../layers/palettes';
import { particleLabel } from '../layers/particle-look';
import { lightMode } from '../boot-guard';
import { h, icon } from './dom';
import { ICONS } from './icons';
import { layerNumber, layerPrefs } from './layer-units';

const CYCLE: Partial<Record<UnitKind, { key: keyof UnitPrefs; values: string[] }>> = {
  temperature: { key: 'temperature', values: ['C', 'F'] },
  speed: { key: 'speed', values: ['kmh', 'ms', 'kt', 'bft', 'mph'] },
  pressure: { key: 'pressure', values: ['hPa', 'inHg', 'mmHg'] },
  precipitation: { key: 'precipitation', values: ['mm', 'in'] },
  snowfall: { key: 'precipitation', values: ['mm', 'in'] },
  length: { key: 'length', values: ['m', 'ft'] },
  waveHeight: { key: 'length', values: ['m', 'ft'] },
  snow: { key: 'length', values: ['m', 'ft'] }
};

/** Tick values to label: about five, at stops, evenly spread. */
export function legendTicks(values: number[], count = 5): number[] {
  if (values.length <= count) return values;
  const out: number[] = [];
  for (let i = 0; i < count; i++) out.push(values[Math.round((i * (values.length - 1)) / (count - 1))]);
  return out;
}

/**
 * Labels for the legend ticks. Palette stops are in the map files' base units (m/s, °C, mm…):
 * they are converted exactly once, here, into the user's units.
 */
export function tickLabels(stops: { value: number }[], kind: UnitKind, prefs: UnitPrefs): { index: number; label: string }[] {
  return legendTicks(stops.map((_, i) => i)).map((i) => ({ index: i, label: formatNumber(stops[i].value, kind, prefs) }));
}

export class Legend {
  readonly el: HTMLElement;
  private bar: HTMLElement;
  private ticks: HTMLElement;
  private unit: HTMLButtonElement;
  private unitText = h('span');
  private title: HTMLElement;
  private source: HTMLElement;
  private moving = h('span.legend__moving');
  private status: MapStatus | null = null;

  constructor(private ctx: AppContext, controller: WeatherController) {
    this.title = h('span.legend__title');
    this.unit = h('button.legend__unit', { type: 'button', onclick: () => this.cycleUnit() }, this.unitText, icon(ICONS.swap));
    this.bar = h('div.legend__bar', { 'aria-hidden': 'true' });
    this.ticks = h('div.legend__ticks', { 'aria-hidden': 'true' });
    this.source = h('span.legend__source');
    this.el = h('figure.legend.surface', { 'aria-label': L('Légende', 'Legend') }, h('figcaption.legend__head', null, this.title, this.unit), this.bar, this.ticks, this.source, this.moving);
    controller.subscribe((s) => {
      this.status = s;
      this.render();
    });
    ctx.settings.subscribe(() => this.render());
    ctx.store.on(['palette', 'level', 'particles'], () => this.render());
  }

  private cycleUnit() {
    const kind = this.status?.layer.unit;
    const spec = kind && CYCLE[kind];
    if (!spec) return;
    const units = this.ctx.settings.get().units;
    const i = spec.values.indexOf(units[spec.key] as string);
    const next = spec.values[(i + 1) % spec.values.length];
    this.ctx.settings.update({ units: { ...units, [spec.key]: next } as UnitPrefs });
    this.ctx.announce(L(`Unité : ${unitLabel(kind, this.ctx.settings.get().units)}`, `Unit: ${unitLabel(kind, this.ctx.settings.get().units)}`));
  }

  private render() {
    const s = this.status;
    if (!s) return;
    const { layer, model } = s;
    const prefs = layerPrefs(layer, this.ctx.settings.get().units);
    const mode = this.ctx.store.get().palette;
    const stops = paletteStops(layer.palette, mode);
    // Stops are evenly spaced on the bar: palettes are dense where values matter most
    const pos = (i: number) => (i / Math.max(1, stops.length - 1)) * 100;
    this.bar.style.background = `linear-gradient(to right, ${stops.map((st, i) => `${rgba({ ...st, alpha: Math.max(st.alpha, 0.35) })} ${pos(i).toFixed(2)}%`).join(', ')})`;
    this.ticks.replaceChildren(
      ...tickLabels(stops, layer.unit, prefs).map(({ index }) => h('span', { style: { left: `${pos(index)}%` } }, layerNumber(layer, stops[index].value, prefs)))
    );
    this.title.textContent = layer.label;
    const label = unitLabel(layer.unit, prefs, layer.rate);
    this.unitText.textContent = label;
    const cyclable = Boolean(CYCLE[layer.unit]);
    this.unit.disabled = !cyclable;
    this.unit.title = cyclable ? L('Changer d’unité', 'Change the unit') : '';
    this.unit.setAttribute('aria-label', cyclable ? L(`Unité ${label}, changer d’unité`, `Unit ${label}, change the unit`) : L(`Unité ${label}`, `Unit ${label}`));
    const grid = s.source?.domain.endsWith('025') ? L(', grille 0,25°', ', 0.25° grid') : s.source?.domain.endsWith('013') ? L(', grille 0,13°', ', 0.13° grid') : '';
    this.source.textContent = s.kind === 'unavailable' ? (s.reason ?? '') : `${model.label}${grid}`;
    // What moves on the map is not always what is coloured
    const drawn = s.kind !== 'unavailable' && s.kind !== 'error';
    this.moving.textContent = drawn && this.ctx.store.get().particles && !lightMode() && !this.ctx.settings.reducedMotion() ? (particleLabel(layer) ?? '') : '';
  }
}
