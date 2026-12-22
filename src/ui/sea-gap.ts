/**
 * Wave and current models have no value in the cells that touch land: a wide grid leaves bays and
 * roads without colour. This note says so when over a quarter of the water on screen is empty, and offers the
 * finest model of the same kind.
 */
import { L } from '../i18n';
import { getValueFromLatLong } from '@openmeteo/weather-map-layer';
import type { AppContext } from '../app';
import { MODELS, type ModelInfo } from '../data/catalogue';
import type { MapStatus, WeatherController } from '../layers/controller';
import { h } from './dom';

/** null: on land. NaN: water without a value. */
type Sample = number | null;

export function hasGap(samples: Sample[]): boolean {
  const water = samples.filter((v) => v !== null);
  return water.length > 0 && water.filter((v) => Number.isNaN(v)).length > water.length / 4;
}

/** Grid step in degrees, from the catalogue's wording ("0,08° (~9 km)"). */
const step = (m: ModelInfo) => parseFloat(m.resolution.replace(',', '.'));

export function finerModel(model: ModelInfo): ModelInfo | null {
  const best = MODELS.filter((m) => m.kind === model.kind && step(m) < step(model)).sort((a, b) => step(a) - step(b))[0];
  return best ?? null;
}

const GRID = 5;

/** Values at points spread over the screen, read from the data already in memory. */
async function sampleView(map: NonNullable<AppContext['map']>, url: string): Promise<Sample[]> {
  const { clientWidth: w, clientHeight: ht } = map.getContainer();
  const out: Promise<Sample>[] = [];
  for (let i = 1; i <= GRID; i++)
    for (let j = 1; j <= GRID; j++) {
      const at: [number, number] = [(w * i) / (GRID + 1), (ht * j) / (GRID + 1)];
      if (!map.queryRenderedFeatures(at, { layers: ['water'] }).length) continue;
      const { lat, lng } = map.unproject(at).wrap();
      out.push(getValueFromLatLong(lat, lng, url, map.getZoom()).then(({ value }) => value ?? NaN));
    }
  return Promise.all(out);
}

export class SeaGapNote {
  readonly el: HTMLElement;
  private status: MapStatus | null = null;
  private seq = 0;

  constructor(
    private ctx: AppContext,
    private controller: WeatherController,
    private sample: (map: NonNullable<AppContext['map']>, url: string) => Promise<Sample[]> = sampleView
  ) {
    this.el = h('p.model-note.sea-gap.surface', { hidden: true, role: 'status' });
    controller.subscribe((s) => {
      this.status = s;
      void this.check();
    });
    ctx.map?.on('moveend', () => void this.check());
  }

  private async check(): Promise<void> {
    const seq = ++this.seq;
    const s = this.status;
    const url = this.controller.fieldUrl;
    const map = this.ctx.map;
    let empty = false;
    if (map && url && s?.kind === 'ready' && s.layer.category === 'sea') {
      try {
        empty = hasGap(await this.sample(map, url));
      } catch {
        // Nothing to say about data that cannot be read
      }
    }
    if (seq !== this.seq) return;
    this.el.hidden = !empty;
    if (!empty || !s) return;
    const finer = finerModel(s.model);
    const why = L(`Pas de valeur ici : la grille de ${s.model.short} (${s.model.resolution}) est trop large près des côtes.`, `No value here: the ${s.model.short} grid (${s.model.resolution}) is too coarse near the coast.`);
    this.el.replaceChildren(why, ...(finer ? [' ', h('button.btn', { type: 'button', onclick: () => this.use(finer) }, L(`Essayer ${finer.short}`, `Try ${finer.short}`))] : []));
  }

  private use(m: ModelInfo): void {
    const { models } = this.ctx.store.get();
    this.ctx.store.update({ models: { ...models, [m.kind]: m.id } });
  }
}
