/**
 * The detailed seamarks of Open Waters (Seamap, https://openwaters.io/charts/seamap), on trial: vector
 * tiles of the OpenStreetMap seamarks, with light sectors and rhythms, rocks, wrecks and restricted
 * areas. Only the symbols of that chart are taken: not its basemap, nor its depths, which are not
 * counted from chart datum. The library and the tiles are asked for only once the option is on.
 */
import type { LayerSpecification, Map as MapLibreMap, SourceSpecification } from 'maplibre-gl';
import { SEAMARKS_MIN_ZOOM } from './seamarks';

export const DETAIL_SOURCE = 'kornog-seamap';
const SPRITE_ID = 'freenauticalchart';
const SPRITE = 'https://tiles.openwaters.io/seamap/sprites/freenauticalchart';
const TILEJSON = 'https://tiles.openwaters.io/seamap/tiles.json';
const PREFIX = 'kornog-sm-';
const ATTRIBUTION = '© <a href="https://openwaters.io/charts/seamap" target="_blank" rel="noopener">Open Waters: Seamap</a> © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap contributors</a>';

/** Their layers, renamed, drawn from the zoom of the other marks on. */
export function detailLayers(layers: LayerSpecification[]): LayerSpecification[] {
  return layers.map((l) => ({ ...l, id: PREFIX + l.id, source: DETAIL_SOURCE, minzoom: Math.max(('minzoom' in l && l.minzoom) || 0, SEAMARKS_MIN_ZOOM) }) as LayerSpecification);
}

async function load(): Promise<LayerSpecification[]> {
  const { layers } = await import('@openwaters/seamap');
  // The glyph server of the basemap has no medium italic
  const { areas, symbols } = layers({ font: (name) => (name.includes('Medium') ? 'Noto Sans Italic' : name) });
  return detailLayers([...areas, ...symbols] as unknown as LayerSpecification[]);
}

export class DetailedSeamarks {
  private on = false;
  private added: string[] = [];
  private seq = 0;

  constructor(
    private map: MapLibreMap,
    private beforeId: string,
    /** The library did not come: the plain marks are to be shown instead. */
    private failed: () => void = () => undefined
  ) {}

  set(on: boolean): void {
    if (on === this.on) return;
    this.on = on;
    if (on) void this.add();
    else this.remove();
  }

  /** Re-add after the basemap style was replaced. */
  rebuild(): void {
    if (!this.on) return;
    this.remove();
    void this.add();
  }

  private async add(): Promise<void> {
    const seq = ++this.seq;
    let layers: LayerSpecification[];
    try {
      layers = await load();
    } catch (e) {
      console.warn('[kornog] detailed marks not loaded', e);
      if (seq === this.seq) {
        this.on = false;
        this.failed();
      }
      return;
    }
    const map = this.map;
    // Switched off or asked again meanwhile, or no style while the graphics context is lost
    if (seq !== this.seq || !this.on || (map.style as unknown) === null) return;
    if (!map.getSprite().some((s) => s.id === SPRITE_ID)) map.addSprite(SPRITE_ID, SPRITE);
    if (!map.getSource(DETAIL_SOURCE)) map.addSource(DETAIL_SOURCE, { type: 'vector', url: TILEJSON, attribution: ATTRIBUTION } as SourceSpecification);
    const before = map.getLayer(this.beforeId) ? this.beforeId : undefined;
    for (const layer of layers) {
      if (!map.getLayer(layer.id)) map.addLayer(layer, before);
      this.added.push(layer.id);
    }
  }

  private remove(): void {
    this.seq++;
    const map = this.map;
    for (const id of this.added) if (map.getLayer(id)) map.removeLayer(id);
    this.added = [];
    if (map.getSource(DETAIL_SOURCE)) map.removeSource(DETAIL_SOURCE);
  }
}
