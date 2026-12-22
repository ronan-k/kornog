/**
 * Tides and tidal streams in words, with what they are worth: the reference of the heights, how far
 * off the times can be, and the official source.
 */
import { narrowsNear, strongestStream, weakestStreams } from '../data/streams';
import { coefficientAt, type PlaceTides } from '../data/tides';
import { convert, formatValue, unitLabel, type UnitPrefs } from '../data/units';
import { h } from '../ui/dom';
import { formatDay } from './charts';

const HOUR = 3600;
/** From this far on, the port's tide is not the tide of the place. */
const NEIGHBOUR_KM = 3;
const TIDE_TABLES = 'https://maree.shom.fr/';
const STREAM_ATLAS = 'https://data.shom.fr/';

const clock = (t: number, tz: string) => new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit', timeZone: tz }).format(t * 1000);
/** To the nearest five minutes. */
const rounded = (t: number) => Math.round(t / 300) * 300;
export const approxClock = (t: number, tz: string): string => clock(rounded(t), tz);

export function coefficientLabel(place: { lat: number; lon: number }, highWater: number): string | null {
  const c = coefficientAt(place.lat, place.lon, highWater);
  return c === null ? null : `coef. env. ${c}`;
}

/** A stream speed (m/s) with one decimal: half a knot matters here. */
export function streamSpeed(ms: number, prefs: UnitPrefs): string {
  if (prefs.speed === 'bft') return `${(ms * 1.943844).toFixed(1).replace('.', ',')} nd`;
  return `${convert(ms, 'speed', prefs).toFixed(1).replace('.', ',')} ${unitLabel('speed', prefs)}`;
}

/** The next eight high and low waters; null when the place has none to show. */
export function tideList(tides: PlaceTides, place: { lat: number; lon: number }, tz: string, prefs: UnitPrefs): HTMLElement | null {
  if (tides.kind === 'none' || !tides.extremes.length) return null;
  const reference = tides.kind === 'port' ? 'au-dessus du zéro des cartes' : 'par rapport au niveau moyen, pas au zéro des cartes';
  return h(
    'ol.tide-list',
    { 'aria-label': `Prochaines pleines et basses mers, hauteurs ${reference}` },
    ...tides.extremes.slice(0, 8).map((e) => {
      const coefficient = e.kind === 'high' ? coefficientLabel(place, e.t) : null;
      const height = formatValue(e.h, 'waveHeight', prefs);
      return h(
        'li',
        { class: `tide-list__item tide-list__item--${e.kind}` },
        h('span.tide-list__kind', null, e.kind === 'high' ? 'Pleine mer' : 'Basse mer'),
        h('span', null, ` ${formatDay(rounded(e.t), tz)} vers ${approxClock(e.t, tz)} `),
        h('span.tide-list__h', null, tides.kind === 'model' && e.h > 0 ? `+${height}` : height, coefficient ? h('span.tide-list__coef', null, `, ${coefficient}`) : null)
      );
    })
  );
}

export function tideTitle(tides: PlaceTides): string {
  if (tides.kind !== 'port') return 'Marée';
  const { port, km } = tides;
  return `Marée à ${port.name.replace(/ \(.*/, '')}${km >= 2 ? `, à ${Math.round(km)} km` : ''}`.replace(' à Le ', ' au ').replace(' à Les ', ' aux ').replace(' à Port du ', ' au Port du ');
}

export function tideNotes(tides: PlaceTides): string {
  if (tides.kind === 'none') return `${tides.why ?? 'Pas de niveau de la mer pour ce lieu.'} Kornog n’y donne pas d’heure de marée.`;
  if (tides.kind === 'port' && tides.km >= NEIGHBOUR_KM) {
    // Camaret is 14 km from Brest: high water 12 min earlier and 0.5 m lower there
    const minutes = Math.ceil((tides.port.minutes + tides.km) / 5) * 5;
    const cm = Math.ceil((30 + 2 * tides.km) / 10) * 10;
    return `Marée calculée à ${tides.port.name.replace(/ \(.*/, '')}, pas ici : heures à ${minutes} min près et hauteurs à ${cm} cm près pour ce lieu. Pour une profondeur, prenez la marée de votre port dans l’annuaire du Shom. Hauteurs au-dessus du zéro des cartes, sans l’effet du vent ni de la pression.`;
  }
  if (tides.kind === 'port')
    return `Marée calculée, heures à ${tides.port.minutes} min près. Hauteurs au-dessus du zéro des cartes, à 30 cm près, sans l’effet du vent ni de la pression.`;
  const heights = 'Hauteurs par rapport au niveau moyen de la mer, pas au-dessus du zéro des cartes : ne pas s’en servir pour calculer une profondeur.';
  if (tides.small) return `Marée faible ici : le vent et la pression font varier le niveau autant qu’elle, les heures sont très incertaines. ${heights}`;
  return `Marée tirée d’un modèle : heures à une demi-heure près, davantage au fond des baies et dans les estuaires. ${heights}`;
}

const outside = (href: string, text: string) => h('a', { href, target: '_blank', rel: 'noopener' }, text, h('span.sr-only', null, ' (nouvel onglet)'));

export function tideSource(tides: PlaceTides, withCoefficient: boolean): HTMLElement {
  return h(
    'p.small.muted.tide-source',
    null,
    'Pour naviguer, seul fait foi l’',
    outside(TIDE_TABLES, 'annuaire des marées du Shom'),
    '.',
    withCoefficient ? ' Coefficient calculé pour Brest, à 3 points près.' : null,
    tides.kind === 'port'
      ? [' Constantes harmoniques : ', outside('https://doi.org/10.17882/109129', 'TICON-4'), ' (CC BY 4.0) ; niveau moyen : Shom, Références altimétriques maritimes (Licence Ouverte 2.0).']
      : null
  );
}

/** One sentence for a place near a narrows, over the next 24 hours; null elsewhere. */
export function streamSentence(lat: number, lon: number, now: number, tz: string, prefs: UnitPrefs): string | null {
  const n = narrowsNear(lat, lon);
  if (!n) return null;
  const top = strongestStream(n, now, now + 24 * HOUR);
  if (!top) return `${n.name} : courant fort, bien plus que sur la carte ; Kornog n’a pas de chiffre ici.`;
  const day = formatDay(top.t, tz) === formatDay(now, tz) ? '' : `${formatDay(top.t, tz)} `;
  return `${n.name} : courant jusqu’à ${streamSpeed(top.speed, prefs)} ${day}vers ${clock(top.t, tz)}, au plus fort du passage.`;
}

/** « Au plus faible vers 09:00 (0,4 nd), 15:30 (0,3 nd) » over the next 24 hours; null without figures. */
export function slackSentence(lat: number, lon: number, now: number, tz: string, prefs: UnitPrefs): string | null {
  const n = narrowsNear(lat, lon);
  const times = n ? weakestStreams(n, now, now + 24 * HOUR) : [];
  if (!times.length) return null;
  const today = formatDay(now, tz);
  return `Au plus faible vers ${times.map((s) => `${formatDay(s.t, tz) === today ? '' : `${formatDay(s.t, tz)} `}${clock(s.t, tz)} (${streamSpeed(s.speed, prefs)})`).join(', ')}.`;
}

export function streamSource(figures: boolean): HTMLElement {
  if (!figures) return h('p.small.muted.tide-source', null, 'Voir les ', outside(STREAM_ATLAS, 'atlas de courants du Shom'), ' avant d’y passer.');
  return h(
    'p.small.muted.tide-source',
    null,
    'Courant de marée seul, sans le vent, interpolé entre les coefficients 45 et 95. Produit non certifié pour la navigation : voir les ',
    outside(STREAM_ATLAS, 'atlas de courants du Shom'),
    '. Source : Shom, 2026, ',
    outside('https://dx.doi.org/10.17183/ATLASCOURANTS2D_NETCDF', 'Atlas de courants de marée 2D'),
    ', Licence Ouverte 2.0.'
  );
}
