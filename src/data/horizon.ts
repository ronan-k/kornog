/**
 * Forecast horizons and the automatic model switch.
 *
 * Regional models stop early (AROME about 2 days, ICON-D2 2 days). When the timeline goes past the
 * model the user chose, the map shows the next best model that still covers that time, and comes
 * back as soon as the time is within range again. The user's choice itself is never changed: the
 * URL keeps it, and the effective model is only what is drawn.
 */
import { L, LOCALE } from '../i18n';
import { REFERENCE_MODEL_BY_KIND, modelCovers, type ModelInfo } from './catalogue';
import type { Step } from './runs';

/** A model with the end of its forecast (UTC ms of its last valid time), null while unknown. */
export interface HorizonEntry {
  model: ModelInfo;
  end: number | null;
}

export interface Place {
  lon: number;
  lat: number;
}

/**
 * Nominal horizon in hours, used only to order fallbacks (shortest first) before the real runs
 * are known. The real end always comes from the published run.
 */
const NOMINAL_HOURS: Record<string, number> = {
  arome_hd: 48,
  icon_d2: 48,
  icon_ch1: 33,
  icon_ch2: 120,
  icon_2i: 72,
  ukmo_uk: 54,
  knmi_europe: 60,
  dmi: 60,
  chmi: 48,
  claef: 60,
  metno_nordic: 66,
  hrrr: 48,
  nbm: 264,
  rrfs: 60,
  gem_hrdps: 48,
  jma_msm: 78,
  arome: 51,
  arpege_europe: 102,
  arpege_world: 102,
  icon_eu: 120,
  icon: 180,
  ukmo_global: 168,
  gem_global: 240,
  jma_gsm: 264,
  cma_grapes: 240,
  ecmwf_ifs: 360,
  ecmwf_ifs025: 360,
  gfs: 384
};
const nominal = (m: ModelInfo): number => NOMINAL_HOURS[m.id] ?? 168;

export interface EffectiveModel {
  /** Model drawn on the map. */
  model: ModelInfo;
  /** Model the user chose (what the URL keeps). */
  chosen: ModelInfo;
  switched: boolean;
  /** End of the chosen model's forecast (UTC ms), when known. */
  chosenEnd: number | null;
  /** The time is past every model's horizon: nothing can show it, the map clamps. */
  uncovered: boolean;
}

/**
 * Fallbacks for a model, best first: same provider's models with a longer horizon (shortest first,
 * AROME, ARPEGE Europe, ARPEGE Monde), then the kind's reference global model (ECMWF IFS). Regional models that do not cover `place` are left out.
 */
export function fallbackChain(chosen: ModelInfo, catalogue: readonly HorizonEntry[], place?: Place): HorizonEntry[] {
  const ok = (e: HorizonEntry) => e.model.id !== chosen.id && e.model.kind === chosen.kind && (!place || modelCovers(e.model, place.lon, place.lat));
  const pool = catalogue.filter(ok);
  const longer = pool.filter((e) => e.model.provider === chosen.provider && nominal(e.model) > nominal(chosen));
  longer.sort((a, b) => nominal(a.model) - nominal(b.model));
  const taken = new Set(longer.map((e) => e.model.id));
  const reference = pool.filter((e) => e.model.id === REFERENCE_MODEL_BY_KIND[chosen.kind] && !taken.has(e.model.id));
  for (const e of reference) taken.add(e.model.id);
  return [...longer, ...reference];
}

/**
 * The model to draw for a time (UTC ms): the chosen one while it covers the time, else the first
 * fallback whose forecast reaches it. Pure: the caller supplies the horizons it knows.
 */
export function effectiveModel(chosen: ModelInfo, time: number, catalogue: readonly HorizonEntry[], place?: Place): EffectiveModel {
  const own = catalogue.find((e) => e.model.id === chosen.id);
  const chosenEnd = own?.end ?? null;
  const stay = (uncovered = false): EffectiveModel => ({ model: chosen, chosen, switched: false, chosenEnd, uncovered });
  if (chosenEnd === null || time <= chosenEnd) return stay();
  for (const e of fallbackChain(chosen, catalogue, place)) {
    if (e.end !== null && time <= e.end) return { model: e.model, chosen, switched: true, chosenEnd, uncovered: false };
  }
  return stay(true);
}

/** Chosen model's steps followed by the later steps of each fallback, in order of time. */
export function extendTimeline(own: Step[], fallbacks: Step[][]): Step[] {
  if (!own.length) return own;
  let out = own;
  let last = own[own.length - 1].time.getTime();
  for (const steps of fallbacks) {
    const later = steps.filter((s) => s.time.getTime() > last);
    if (!later.length) continue;
    if (out === own) out = [...own];
    out.push(...later);
    last = later[later.length - 1].time.getTime();
  }
  return out;
}

const dayFmt = (tz: string) => new Intl.DateTimeFormat(LOCALE, { weekday: 'short', day: 'numeric', timeZone: tz });
const hourFmt = (tz: string) => new Intl.DateTimeFormat(LOCALE, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: tz });

/** « lun. 21 à 12:00 » */
export function formatHorizonEnd(ms: number, tz?: string): string {
  const zone = tz ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  return L(`${dayFmt(zone).format(ms)} à ${hourFmt(zone).format(ms)}`, `${dayFmt(zone).format(ms)} at ${hourFmt(zone).format(ms)}`);
}

/** « d’AROME » before a vowel, « de GFS » before a consonant. */
export function ofModel(short: string): string {
  return L(/^[AEIOUYÀÂÉÈÊ]/i.test(short) ? `d’${short}` : `de ${short}`, `of ${short}`);
}

/** « AROME s’arrête le lun. 21 à 12:00 : affichage d’ARPEGE au-delà », or null when not switched. */
export function describeSwitch(r: EffectiveModel, tz?: string): string | null {
  if (!r.switched || r.chosenEnd === null) return null;
  return L(`${r.chosen.short} s’arrête le ${formatHorizonEnd(r.chosenEnd, tz)} : affichage ${ofModel(r.model.short)} au-delà`, `${r.chosen.short} ends on ${formatHorizonEnd(r.chosenEnd, tz)}: ${r.model.short} shown beyond`);
}
