/** The answer in the words of a club racer. No figure finer than a forecast wind allows. */
import { L, LOCALE } from '../../i18n';
import type { UnitPrefs } from '../../data/units';
import { KM_PER_NM } from '../geo';
import { windText } from '../route-wind';
import { WIND_ERROR_KN, type Comparison, type Finding, type LegGap } from './compare';
import type { Refusal } from './run';
import type { Way } from './track';

const MIN = 60_000;
const nb = '\u00a0';
const one = new Intl.NumberFormat(LOCALE, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const clock = new Intl.DateTimeFormat(LOCALE, { hour: '2-digit', minute: '2-digit' });
export const at = (t: number) => clock.format(t);
const kn = (v: number) => L(`${one.format(v)}${nb}nd`, `${one.format(v)}${nb}kn`);

/** To the minute under ten, to five minutes above. */
export function roughMin(ms: number): number {
  const m = Math.abs(ms) / MIN;
  return m < 10 ? Math.round(m) : Math.round(m / 5) * 5;
}

export function duration(min: number): string {
  const [hh, mm] = [Math.floor(min / 60), min % 60];
  if (!hh) return `${mm}${nb}min`;
  return mm ? L(`${hh}${nb}h${nb}${String(mm).padStart(2, '0')}`, `${hh}${nb}h ${mm}${nb}min`) : `${hh}${nb}h`;
}
const rough = (ms: number) => duration(roughMin(ms));

/** « départ », « passage 2 », « arrivée »: `n` counts from the start, `last` is the finish. */
export const placeName = (n: number, last: number): string => (n === 0 ? L('Départ', 'Start') : n === last ? L('Arrivée', 'Finish') : L(`Passage${nb}${n}`, `Mark${nb}${n}`));

function legName(leg: number, last: number): string {
  if (last === 1) return L('Tout le parcours', 'The whole course');
  const to = leg + 1 === last ? L('à l’arrivée', 'to the finish') : L(`au passage${nb}${leg + 1}`, `to mark${nb}${leg + 1}`);
  return leg === 0 ? L(`Du départ ${to}`, `From the start ${to}`) : L(`Du passage${nb}${leg} ${to}`, `From mark${nb}${leg} ${to}`);
}

const WAY: Record<Way, string> = { beat: L('au près', 'upwind'), reach: L('au largue', 'on a reach'), run: L('au portant', 'downwind') };

export function headline(c: Comparison): string {
  if (c.verdict === 'faster') return L(`Plus vite que la polaire, d’environ ${rough(c.gapMs)}`, `Faster than the polar, by about ${rough(c.gapMs)}`);
  if (c.verdict === 'lost') return L(`Environ ${rough(c.gapMs)} perdues sur la route idéale`, `About ${rough(c.gapMs)} lost to the ideal route`);
  if (roughMin(c.gapMs) <= 3) return L('Aussi bien que la route idéale, à quelques minutes près', 'As good as the ideal route, give or take a few minutes');
  return L(`Environ ${rough(c.gapMs)} d’écart, trop peu pour conclure`, `About ${rough(c.gapMs)} apart, too little to conclude`);
}

/** Both times, the ideal one no finer than the gap. */
export function timesText(c: Comparison): string {
  const mine = Math.round(c.actualMs / MIN);
  const ideal = mine - Math.sign(c.gapMs) * roughMin(c.gapMs);
  return L(`Vous${nb}: ${duration(mine)}. Route idéale${nb}: environ ${duration(ideal)}.`, `You: ${duration(mine)}. Ideal route: about ${duration(ideal)}.`);
}

/** The one line on what the figure is worth. */
export function doubt(c: Comparison, u: UnitPrefs): string {
  const off = u.speed === 'bft' || u.speed === 'kt' ? kn(WIND_ERROR_KN) : windText(WIND_ERROR_KN, u);
  const model = L('Vent prévu par un modèle, pas mesuré sur l’eau', 'Wind forecast by a model, not measured on the water');
  if (c.verdict === 'faster') return L(`${model}${nb}: il soufflait sans doute plus fort, ou votre réglage d’équipage est prudent.`, `${model}: it probably blew harder, or your crew setting is cautious.`);
  const [low, high] = c.range;
  if (low === null || low <= 0) return L(`${model}${nb}: avec ${off} de moins, la route idéale n’aurait pas fait mieux que vous.`, `${model}: with ${off} less, the ideal route would have done no better than you.`);
  const [a, b] = high === null ? [0, 0] : [roughMin(Math.min(low, high)), roughMin(Math.max(low, high))];
  if (a === b) return L(`${model}${nb}: l’écart est donné à quelques minutes près.`, `${model}: the gap is given to within a few minutes.`);
  return L(`${model}${nb}: avec ${off} de moins ou de plus, l’écart va de ${duration(a)} à ${duration(b)}.`, `${model}: with ${off} less or more, the gap runs from ${duration(a)} to ${duration(b)}.`);
}

/** Where the gap comes from, the shares that count, largest first. */
export function shares(c: Comparison): string {
  const names = { route: L('route', 'route'), speed: L('vitesse', 'speed'), turns: L('manœuvres', 'manoeuvres') };
  const parts = (Object.keys(names) as (keyof typeof names)[]).filter((k) => c.parts[k] >= 2 * MIN).sort((a, b) => c.parts[b] - c.parts[a]);
  return parts.map((k) => L(`${names[k]} ${rough(c.parts[k])}`, `${names[k]} ${rough(c.parts[k])}`)).join(', ');
}

export const findingTitle = (f: Finding, last: number): string => L(`${legName(f.leg, last)}, de ${at(f.from)} à ${at(f.to)}`, `${legName(f.leg, last)}, ${at(f.from)} to ${at(f.to)}`);

export function findingText(f: Finding, g: LegGap, turnLossS: number, u: UnitPrefs): string {
  const m = rough(f.ms);
  const said = (): string => {
    if (f.cause === 'speed') return L(`Environ ${m} de vitesse, ${WAY[f.way]}${nb}: ${kn(f.kn!)} en moyenne, la polaire donnait ${kn(f.polarKn!)} dans ${windText(f.twsKn!, u)} de vent.`, `About ${m} of speed, ${WAY[f.way]}: ${kn(f.kn!)} on average, the polar gave ${kn(f.polarKn!)} in ${windText(f.twsKn!, u)} of wind.`);
    if (f.cause === 'turns') return L(`Environ ${m} en manœuvres${nb}: ${g.turns} ${WAY[f.way]}, ${g.idealTurns} suffisaient (${turnLossS}${nb}s comptées pour chacune).`, `About ${m} in manoeuvres: ${g.turns} ${WAY[f.way]}, ${g.idealTurns} would have done (${turnLossS}${nb}s counted for each).`);
    if (!g.apart) return L(`Environ ${m} de route${nb}: un chemin moins bon, sans grand détour.`, `About ${m} of route: a poorer way, without a wide detour.`);
    const nm = `${one.format(g.apart.km / KM_PER_NM)}${nb}NM`;
    return L(`Environ ${m} de route${nb}: vous êtes passé jusqu’à ${nm} plus à ${g.apart.side === 'left' ? 'gauche' : 'droite'} que la route idéale.`, `About ${m} of route: you went up to ${nm} further ${g.apart.side} than the ideal route.`);
  };
  return f.sure ? said() : `${said()} ${L('Pas sûr\u00a0: un vent un peu plus faible suffit à l’expliquer.', 'Not certain: a slightly weaker wind is enough to explain it.')}`;
}

export function refusalText(why: Refusal): string {
  switch (why) {
    case 'short':
      return L('Trace trop courte\u00a0: il faut au moins une heure de course. En dessous, l’erreur du vent prévu pèse plus que l’écart.', 'Track too short: it takes at least one hour of racing. Below that, the error of the forecast wind outweighs the gap.');
    case 'small':
      return L('Parcours trop petit\u00a0: moins de 3\u00a0NM de large, soit une ou deux mailles du modèle de vent. Pour un parcours banane, voyez l’analyse de l’outil Régate.', 'Course too small: less than 3\u00a0NM across, one or two cells of the wind model. For a windward-leeward, see the review in the Race tool.');
    case 'laps':
      return L('Tours trop courts\u00a0: moins de 1\u00a0NM entre deux passages, ou trop de passages. Le modèle de vent ne voit pas ce qui s’y joue.', 'Laps too short: less than 1\u00a0NM between marks, or too many marks. The wind model does not see what happens there.');
    case 'loop':
      return L('Départ et arrivée au même endroit et aucun passage reconnu\u00a0: ajoutez l’heure d’une bouée ou d’une pointe contournée.', 'Start and finish in the same place and no mark recognised: add the time of a buoy or a headland you rounded.');
    case 'long':
      return L('Trop long\u00a0: réservé aux parcours côtiers, 36\u00a0h et 150\u00a0NM au plus. Réglez le départ et l’arrivée.', 'Too long: for coastal courses only, 36\u00a0h and 150\u00a0NM at most. Set the start and the finish.');
    case 'holes':
      return L('Trop de trous dans la trace\u00a0: le GPS était coupé pendant plus d’un cinquième du temps.', 'Too many holes in the track: the GPS was off for more than a fifth of the time.');
    case 'calm':
      return L('Presque pas de vent prévu ce jour-là\u00a0: moins de 5\u00a0nœuds en moyenne. Le moindre souffle non prévu change tout, la comparaison ne dirait rien.', 'Almost no wind forecast that day: less than 5\u00a0knots on average. The slightest unforecast breath changes everything, the comparison would say nothing.');
    case 'no-wind':
      return L('Pas de vent connu pour cette date et cet endroit.', 'No known wind for that date and place.');
    case 'quota':
      return L('Le quota gratuit du service météo est épuisé pour le moment. La trace reste ici\u00a0: réessayez plus tard.', 'The weather service’s free quota is used up for now. The track stays here: try again later.');
    case 'slow':
      return L('Le service météo n’a pas répondu. La trace reste ici\u00a0: réessayez dans une minute.', 'The weather service did not answer. The track stays here: try again in a minute.');
    case 'offline':
      return L('Il faut une connexion pour lire le vent de ce jour-là.', 'It takes a connection to read the wind of that day.');
    case 'no-route':
      return L('Aucune route idéale trouvée entre ces passages dans ce vent. Vérifiez le départ, l’arrivée et les passages.', 'No ideal route found between these marks in this wind. Check the start, the finish and the marks.');
  }
}
