/**
 * Finding a buoy, a beacon or a light by its name, to steer for it. The names are those of
 * OpenStreetMap kept with the app (scripts/build-mark-names.mjs), loaded at the first search, so
 * they are found without a network too. A mark may be missing, moved or renamed.
 */
import { L } from '../i18n';
import { TIDE_PORTS } from './tide-ports';
import { TIDE_PORTS_MORE } from './tide-ports-more';

export interface FoundMark {
  name: string;
  lat: number;
  lon: number;
  /** « Cardinale sud, près de Port du Crouesty » */
  detail: string;
  /** The name typed is the whole name of the mark. */
  exact: boolean;
}

const KINDS: Record<string, string> = {
  N: L('Cardinale nord', 'North cardinal'),
  S: L('Cardinale sud', 'South cardinal'),
  E: L('Cardinale est', 'East cardinal'),
  W: L('Cardinale ouest', 'West cardinal'),
  p: L('Marque bâbord', 'Port mark'),
  s: L('Marque tribord', 'Starboard mark'),
  y: L('Marque spéciale', 'Special mark'),
  f: L('Eaux saines', 'Safe water mark'),
  i: L('Danger isolé', 'Isolated danger'),
  l: L('Feu', 'Light')
};

const plain = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[’'-]/g, ' ').toLowerCase().replace(/\s+/g, ' ').trim();
/** Words a sailor may put before the name. */
const ASKING = /^(?:(?:la |le )?(?:balise|bouee|tourelle|perche|phare|feu|cardinale|marque|buoy|beacon|light)(?: (?:cardinale|nord|sud|est|ouest|de la|de l|des|du|de|d))* )+/;
const MOST = 6;
const PORT_KM = 40;

/** Whether the text asks for a mark rather than a town. */
export const asksForMark = (text: string): boolean => ASKING.test(`${plain(text)} `);

const km = (a: { lat: number; lon: number }, b: { lat: number; lon: number }) => Math.hypot((a.lat - b.lat) * 111.2, (a.lon - b.lon) * 111.2 * Math.cos((a.lat * Math.PI) / 180));

function where(p: { lat: number; lon: number }): string | null {
  const port = [...TIDE_PORTS, ...TIDE_PORTS_MORE].reduce((a, b) => (km(p, b) < km(p, a) ? b : a));
  return km(p, port) <= PORT_KM ? L(`près de ${port.name}`, `near ${port.name}`) : null;
}

/**
 * Marks are offered when the text asks for one, or when no place of the service bears that name: the
 * search of a town stays as it was.
 */
export const wantsMarks = (text: string, places: readonly { name: string }[]): boolean => asksForMark(text) || !places.some((p) => ` ${plain(p.name)}`.includes(` ${plain(text)}`));

type Row = [string, string, number, number];

/** Whole names first, then the nearest to `centre`. */
export async function marksNamed(text: string, centre: { lat: number; lon: number }): Promise<FoundMark[]> {
  const whole = plain(text);
  const q = plain(`${whole} `.replace(ASKING, '')) || whole;
  if (q.length < 3) return [];
  const rows = (await import('../layers/marks/names.json')).default as unknown as Row[];
  return rows
    .flatMap(([name, kind, lat, lon]) => {
      const n = plain(name);
      return ` ${n}`.includes(` ${q}`) ? [{ name, kind, lat: lat / 1e5, lon: lon / 1e5, exact: n === q || n === whole }] : [];
    })
    .sort((a, b) => Number(b.exact) - Number(a.exact) || km(centre, a) - km(centre, b))
    .slice(0, MOST)
    .map(({ name, kind, lat, lon, exact }) => ({ name, lat, lon, exact, detail: [KINDS[kind], where({ lat, lon })].filter(Boolean).join(', ') }));
}
