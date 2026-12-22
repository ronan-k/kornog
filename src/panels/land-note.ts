/** « Prévision à terre » : the wind told is the land's, and the way to the forecast on the water nearby. */
import { L } from '../i18n';
import type { IsWater, SeaSearch } from '../data/nearest-sea';
import { h } from '../ui/dom';

interface Place {
  lat: number;
  lon: number;
}

export function createLandNote(place: Place, search: (lat: number, lon: number) => Promise<SeaSearch | null>, open: (sea: Place) => void): HTMLElement {
  const el = h('p.land-note', { hidden: true });
  void search(place.lat, place.lon)
    .then((r) => {
      if (!r?.land) return;
      const { sea } = r;
      el.append(sea ? L('Prévision à terre : souvent moins de vent.', 'Forecast on land: often less wind.') : L('Prévision à terre.', 'Forecast on land.'));
      if (sea) el.append(' ', h('button.land-note__go', { type: 'button', onclick: () => open({ lat: sea.lat, lon: sea.lon }) }, L(`Voir en mer, à ${String(sea.km).replace('.', ',')} km`, `See it at sea, ${sea.km} km away`)));
      el.hidden = false;
    })
    // No coastline, no claim
    .catch(() => undefined);
  return el;
}

const Z = 12;

/** Searches the basemap's own coastline, a few tiles at most. */
export async function searchSea(lat: number, lon: number): Promise<SeaSearch | null> {
  const [{ nearestSea }, { insideWater, readWater }] = await Promise.all([import('../data/nearest-sea'), import('../map/water-tiles')]);
  const tiles = new Map<string, ReturnType<typeof readWater>>();
  const isWater: IsWater = async (la, lo) => {
    const s = Math.sin((la * Math.PI) / 180);
    const x = ((lo + 180) / 360) * 2 ** Z;
    const y = (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * 2 ** Z;
    const key = `${Math.floor(x)}/${Math.floor(y)}`;
    let tile = tiles.get(key);
    if (!tile) tiles.set(key, (tile = readWater(Z, Math.floor(x), Math.floor(y))));
    const t = await tile;
    return t && insideWater(t.shapes, ((x % 1) + t.dx) / t.scale, ((y % 1) + t.dy) / t.scale);
  };
  return nearestSea(lat, lon, isWater);
}
