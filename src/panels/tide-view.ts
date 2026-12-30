/**
 * Tides and tidal streams in words, with what they are worth: the reference of the heights, how far
 * off the times can be, and the official source.
 */
import { L, LOCALE } from '../i18n';
import { narrowsNear, strongestStream, weakestStreams } from '../data/streams';
import { coefficientAt, type PlaceTides } from '../data/tides';
import { convert, formatValue, unitLabel, type UnitPrefs } from '../data/units';
import { h } from '../ui/dom';
import { formatDay } from './charts';

const HOUR = 3600;
/** From this far on, the port's tide is not the tide of the place. */
const NEIGHBOUR_KM = 3;
export const TIDE_TABLES = 'https://maree.shom.fr/';
const STREAM_ATLAS = 'https://data.shom.fr/';

const clock = (t: number, tz: string) => new Intl.DateTimeFormat(LOCALE, { hour: '2-digit', minute: '2-digit', timeZone: tz }).format(t * 1000);
/** To the nearest five minutes. */
const rounded = (t: number) => Math.round(t / 300) * 300;
export const approxClock = (t: number, tz: string): string => clock(rounded(t), tz);

export function coefficientLabel(place: { lat: number; lon: number }, highWater: number, spelledOut = false): string | null {
  const c = coefficientAt(place.lat, place.lon, highWater);
  return c === null ? null : L(`coef. env. ${c}`, spelledOut ? `coefficient about ${c} (French scale)` : `coef. about ${c}`);
}

const tenths = (v: number) => L(v.toFixed(1).replace('.', ','), v.toFixed(1));

/** A stream speed (m/s) with one decimal: half a knot matters here. */
export function streamSpeed(ms: number, prefs: UnitPrefs): string {
  if (prefs.speed === 'bft') return `${tenths(ms * 1.943844)} ${L('nd', 'kn')}`;
  return `${tenths(convert(ms, 'speed', prefs))} ${unitLabel('speed', prefs)}`;
}

/** The next eight high and low waters; null when the place has none to show. */
export function tideList(tides: PlaceTides, place: { lat: number; lon: number }, tz: string, prefs: UnitPrefs): HTMLElement | null {
  if (tides.kind === 'none' || !tides.extremes.length) return null;
  const reference = tides.kind === 'port' ? (tides.port.computed ? L('au-dessus de la plus basse mer calculée', 'above the computed lowest tide') : L('au-dessus du zéro des cartes', 'above chart datum')) : L('par rapport au niveau moyen, pas au zéro des cartes', 'relative to mean level, not to chart datum');
  return h(
    'ol.tide-list',
    { 'aria-label': L(`Prochaines pleines et basses mers, hauteurs ${reference}`, `Next high and low waters, heights ${reference}`) },
    ...tides.extremes.slice(0, 8).map((e) => {
      const coefficient = e.kind === 'high' ? coefficientLabel(place, e.t) : null;
      const height = formatValue(e.h, 'waveHeight', prefs);
      return h(
        'li',
        { class: `tide-list__item tide-list__item--${e.kind}` },
        h('span.tide-list__kind', null, e.kind === 'high' ? L('Pleine mer', 'High water') : L('Basse mer', 'Low water')),
        h('span', null, L(` ${formatDay(rounded(e.t), tz)} vers ${approxClock(e.t, tz)} `, ` ${formatDay(rounded(e.t), tz)} around ${approxClock(e.t, tz)} `)),
        h('span.tide-list__h', null, tides.kind === 'model' && e.h > 0 ? `+${height}` : height, coefficient ? h('span.tide-list__coef', null, `, ${coefficient}`) : null)
      );
    })
  );
}

export function tideTitle(tides: PlaceTides): string {
  if (tides.kind !== 'port') return L('Marée', 'Tide');
  const { port, km } = tides;
  const name = port.name.replace(/ \(.*/, '');
  return L(
    `Marée à ${name}${km >= 2 ? `, à ${Math.round(km)} km` : ''}`.replace(' à Le ', ' au ').replace(' à Les ', ' aux ').replace(' à Port du ', ' au Port du '),
    `Tide at ${name}${km >= 2 ? `, ${Math.round(km)} km away` : ''}`
  );
}

export function tideNotes(tides: PlaceTides): string {
  if (tides.kind === 'none') return L(`${tides.why ?? 'Pas de niveau de la mer pour ce lieu.'} Kornog n’y donne pas d’heure de marée.`, `${tides.why ?? 'No sea level for this place.'} Kornog gives no tide times there.`);
  if (tides.kind === 'port' && tides.port.computed) {
    const name = tides.port.name.replace(/ \(.*/, '');
    const weak = tides.small ? L('Marée faible ici : le vent et la pression font varier le niveau autant qu’elle. ', 'Weak tide here: wind and pressure change the level as much as the tide does. ') : '';
    return L(`${weak}Marée calculée à ${name}, non comparée à l’annuaire : heures et hauteurs sont indicatives. Les hauteurs partent de la plus basse mer astronomique calculée, qui peut différer du zéro des cartes de plusieurs dizaines de centimètres : ne pas s’en servir pour calculer une profondeur.`, `${weak}Tide calculated at ${name}, not checked against the tide tables: times and heights are a guide only. Heights start from the computed lowest astronomical tide, which can differ from chart datum by several tens of centimetres: do not use them to work out a depth.`);
  }
  if (tides.kind === 'port' && tides.km >= NEIGHBOUR_KM) {
    // Camaret is 14 km from Brest: high water 12 min earlier and 0.5 m lower there
    const minutes = Math.ceil((tides.port.minutes + tides.km) / 5) * 5;
    const cm = Math.ceil((30 + 2 * tides.km) / 10) * 10;
    return L(`Marée calculée à ${tides.port.name.replace(/ \(.*/, '')}, pas ici : heures à ${minutes} min près et hauteurs à ${cm} cm près pour ce lieu. Pour une profondeur, prenez la marée de votre port dans l’annuaire du Shom. Hauteurs au-dessus du zéro des cartes, sans l’effet du vent ni de la pression.`, `Tide calculated at ${tides.port.name.replace(/ \(.*/, '')}, not here: times to within ${minutes} min and heights to within ${cm} cm for this place. To work out a depth, take the tide of your port from the Shom tide tables. Heights above chart datum, without the effect of wind or pressure.`);
  }
  if (tides.kind === 'port')
    return L(`Marée calculée, heures à ${tides.port.minutes} min près. Hauteurs au-dessus du zéro des cartes, à 30 cm près, sans l’effet du vent ni de la pression.`, `Calculated tide, times to within ${tides.port.minutes} min. Heights above chart datum, to within 30 cm, without the effect of wind or pressure.`);
  const heights = L('Hauteurs par rapport au niveau moyen de la mer, pas au-dessus du zéro des cartes : ne pas s’en servir pour calculer une profondeur.', 'Heights relative to mean sea level, not above chart datum: do not use them to work out a depth.');
  if (tides.small) return L(`Marée faible ici : le vent et la pression font varier le niveau autant qu’elle, les heures sont très incertaines. ${heights}`, `Weak tide here: wind and pressure change the level as much as the tide does, and the times are very uncertain. ${heights}`);
  return L(`Marée tirée d’un modèle : heures à une demi-heure près, davantage au fond des baies et dans les estuaires. ${heights}`, `Tide taken from a model: times to within half an hour, worse at the head of bays and in estuaries. ${heights}`);
}

export const outside = (href: string, text: string) => h('a', { href, target: '_blank', rel: 'noopener' }, text, h('span.sr-only', null, L(' (nouvel onglet)', ' (new tab)')));

export function tideSource(tides: PlaceTides, withCoefficient: boolean): HTMLElement {
  return h(
    'p.small.muted.tide-source',
    null,
    L('Pour naviguer, seul fait foi l’', 'For navigation, rely only on the '),
    outside(TIDE_TABLES, L('annuaire des marées du Shom', 'official Shom tide tables')),
    '.',
    withCoefficient ? L(' Coefficient calculé pour Brest, à 3 points près.', ' Coefficient (French scale, 20 to 120) calculated for Brest, to within 3 points.') : null,
    tides.kind === 'port'
      ? [L(' Constantes harmoniques : ', ' Harmonic constants: '), outside('https://doi.org/10.17882/109129', 'TICON-4'), tides.port.computed ? ' (CC BY 4.0).' : L(' (CC BY 4.0) ; niveau moyen : Shom, Références altimétriques maritimes (Licence Ouverte 2.0).', ' (CC BY 4.0); mean level: Shom, maritime vertical references (Licence Ouverte 2.0).')]
      : null
  );
}

/** One sentence for a place near a narrows, over the next 24 hours; null elsewhere. */
export function streamSentence(lat: number, lon: number, now: number, tz: string, prefs: UnitPrefs): string | null {
  const n = narrowsNear(lat, lon);
  if (!n) return null;
  const top = strongestStream(n, now, now + 24 * HOUR);
  if (!top) return L(`${n.name} : courant fort, bien plus que sur la carte ; Kornog n’a pas de chiffre ici.`, `${n.name}: strong stream, much more than on the chart; Kornog has no figure here.`);
  const day = formatDay(top.t, tz) === formatDay(now, tz) ? '' : L(`${formatDay(top.t, tz)} `, `on ${formatDay(top.t, tz)} `);
  return L(`${n.name} : courant jusqu’à ${streamSpeed(top.speed, prefs)} ${day}vers ${clock(top.t, tz)}, au plus fort du passage.`, `${n.name}: stream up to ${streamSpeed(top.speed, prefs)} ${day}around ${clock(top.t, tz)}, at the strongest point of the passage.`);
}

/** « Au plus faible vers 09:00 (0,4 nd), 15:30 (0,3 nd) » over the next 24 hours; null without figures. */
export function slackSentence(lat: number, lon: number, now: number, tz: string, prefs: UnitPrefs): string | null {
  const n = narrowsNear(lat, lon);
  const times = n ? weakestStreams(n, now, now + 24 * HOUR) : [];
  if (!times.length) return null;
  const today = formatDay(now, tz);
  const list = times.map((s) => `${formatDay(s.t, tz) === today ? '' : `${formatDay(s.t, tz)} `}${clock(s.t, tz)} (${streamSpeed(s.speed, prefs)})`).join(', ');
  return L(`Au plus faible vers ${list}.`, `Weakest around ${list}.`);
}

export function streamSource(figures: boolean): HTMLElement {
  if (!figures) return h('p.small.muted.tide-source', null, L('Voir les ', 'See the '), outside(STREAM_ATLAS, L('atlas de courants du Shom', 'Shom tidal stream atlases')), L(' avant d’y passer.', ' before you go through.'));
  return h(
    'p.small.muted.tide-source',
    null,
    L('Courant de marée seul, sans le vent, interpolé entre les coefficients 45 et 95. Produit non certifié pour la navigation : voir les ', 'Tidal stream alone, without the wind, interpolated between coefficients 45 and 95 (French scale). Not certified for navigation: see the '),
    outside(STREAM_ATLAS, L('atlas de courants du Shom', 'Shom tidal stream atlases')),
    L('. Source : Shom, 2026, ', '. Source: Shom, 2026, '),
    outside('https://dx.doi.org/10.17183/ATLASCOURANTS2D_NETCDF', L('Atlas de courants de marée 2D', '2D tidal stream atlas')),
    ', Licence Ouverte 2.0.'
  );
}
