/**
 * The wind limits of the navigation: « Mes limites » unless others were set for this outing, and the
 * forecast wind of the hour. One set of limits, for the alert as for what comes next.
 */
import { L, LOCALE } from '../i18n';
import { KN_PER_MS } from '../data/units';
import { indexAt } from '../ui/cockpit-data';

/** Limits set apart end when no navigation was under way for this long. */
export const OUTING_MS = 24 * 3_600_000;
const HOUR_S = 3600;

export interface WindLimits {
  windKn: number;
  gustKn: number;
}

/** `seenMs`: last time they were sailed with; null for a threshold kept from before there was one set. */
export interface OwnWind extends WindLimits {
  seenMs: number | null;
}

export interface WindRule extends WindLimits {
  from: 'mine' | 'default' | 'outing' | 'kept';
}

interface HasOwnWind {
  ownWind: OwnWind | null;
}

/** The limits that apply, and whose they are. The settings of the app are in m/s. */
export function windRule(s: HasOwnWind, app: { window: { windMax: number; gustMax: number }; windowChosen: boolean }): WindRule {
  if (s.ownWind) return { windKn: s.ownWind.windKn, gustKn: s.ownWind.gustKn, from: s.ownWind.seenMs === null ? 'kept' : 'outing' };
  return { windKn: app.window.windMax * KN_PER_MS, gustKn: app.window.gustMax * KN_PER_MS, from: app.windowChosen ? 'mine' : 'default' };
}

/** A navigation starts: the limits of an outing that is over go. */
export const startOuting = <S extends HasOwnWind>(s: S, now: number): S => (s.ownWind?.seenMs != null && now - s.ownWind.seenMs > OUTING_MS ? { ...s, ownWind: null } : s);

/** The outing goes on. */
export const keepOuting = <S extends HasOwnWind>(s: S, now: number): S => (s.ownWind?.seenMs != null ? { ...s, ownWind: { ...s.ownWind, seenMs: now } } : s);

/** Which limit the wind is above, null when neither. */
export function windOver(wind: { twsKn: number; gustKn: number | null } | null, limits: WindLimits): { wind: boolean; gust: boolean } | null {
  if (!wind) return null;
  const over = { wind: wind.twsKn > limits.windKn, gust: (wind.gustKn ?? 0) > limits.gustKn };
  return over.wind || over.gust ? over : null;
}

const int = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 0 });
const kn = (v: number) => L(`${int.format(v)}\u00a0nd`, `${int.format(v)}\u00a0kn`);

export function windRuleText(r: WindRule, on: boolean): string {
  if (!on) return L('Alerte vent\u00a0: coupée', 'Wind alert: off');
  if (r.from === 'kept' && r.windKn === r.gustKn) return L(`Alerte vent\u00a0: active à ${kn(r.windKn)}, vent ou rafales`, `Wind alert: on at ${kn(r.windKn)}, wind or gusts`);
  return L(`Alerte vent\u00a0: active à ${kn(r.windKn)}, rafales ${kn(r.gustKn)}`, `Wind alert: on at ${kn(r.windKn)}, gusts ${kn(r.gustKn)}`);
}

export const windFromLimits = (r: WindRule): string =>
  ({
    mine: L('Ce sont vos limites, celles de « Mes limites ».', 'These are your limits, those of “My limits”.'),
    default: L('Ce sont les limites par défaut : vous n’avez pas encore choisi les vôtres.', 'These are the default limits: you have not chosen yours yet.'),
    outing: L('Limites pour cette sortie seulement.', 'Limits for this outing only.'),
    kept: L('C’est le seuil que vous aviez choisi ici. Il reste tant que vous ne prenez pas « Mes limites ».', 'This is the threshold you had chosen here. It stays until you switch to “My limits”.')
  })[r.from];

/** « Rafales prévues de 27 nd, au-dessus de la limite de 25 nd. » */
export function windAlertText(wind: { twsKn: number; gustKn: number | null }, r: WindLimits): string {
  const over = windOver(wind, r);
  const gust = kn(wind.gustKn ?? 0);
  if (over?.wind && over.gust) return L(`Vent prévu de ${kn(wind.twsKn)} et rafales de ${gust}, au-dessus des limites de ${kn(r.windKn)} et ${kn(r.gustKn)}.`, `Forecast wind ${kn(wind.twsKn)} and gusts ${gust}, above the limits of ${kn(r.windKn)} and ${kn(r.gustKn)}.`);
  if (over?.gust) return L(`Rafales prévues de ${gust}, au-dessus de la limite de ${kn(r.gustKn)}.`, `Forecast gusts ${gust}, above the limit of ${kn(r.gustKn)}.`);
  return L(`Vent prévu de ${kn(wind.twsKn)}, au-dessus de la limite de ${kn(r.windKn)}.`, `Forecast wind ${kn(wind.twsKn)}, above the limit of ${kn(r.windKn)}.`);
}

/* ---------------------------------------------------------------- the wind of the hour */

/** UNIX seconds, m/s, degrees. */
export interface WindSeries {
  time: number[];
  speed: (number | null)[];
  gust: (number | null)[];
  dir: (number | null)[];
}

export interface WindNow {
  twsKn: number;
  gustKn: number | null;
  dirFrom: number | null;
  /** The hour of the forecast. */
  atMs: number;
}

/** The forecast hour nearest to now; null when the forecast has none. */
export function windAt(s: WindSeries | null, now: number): WindNow | null {
  if (!s) return null;
  const i = indexAt(s.time, now / 1000);
  const speed = s.speed[i];
  if (i < 0 || speed == null || Math.abs(s.time[i] - now / 1000) > HOUR_S) return null;
  const gust = s.gust[i];
  return { twsKn: speed * KN_PER_MS, gustKn: gust == null ? null : gust * KN_PER_MS, dirFrom: s.dir[i] ?? null, atMs: s.time[i] * 1000 };
}
