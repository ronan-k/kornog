/** What « Réglages avancés » of the route counts as changed, and the polar settings put back. The boat is not one of them. */
import { DEFAULT_WINDOW_LIMITS, type WindowLimits } from '../panels/window';
import { readyMade } from '../panels/window-tab';
import { differing } from '../ui/advanced';
import { bestCrew } from './boats';
import { livedOn } from './lived-apply';
import { DEFAULT_EFFICIENCY, DEFAULT_PRO, type PolarPrefs, type ProSettings } from './polars';
import { DEFAULT_CLEARANCE_NM } from './route-coast';

/** The speeds measured on past sails set these: they come with the boat. */
const MEASURED: (keyof ProSettings)[] = ['effUpwind', 'effDownwind', 'reefTws'];
export const DEFAULT_STEP_MIN = 60;

const proKeys = (p: PolarPrefs) => (Object.keys(DEFAULT_PRO) as (keyof ProSettings)[]).filter((k) => !livedOn(p) || !MEASURED.includes(k));

export function routeChanges(o: { boat: boolean; prefs: PolarPrefs; goRound: boolean; clearance: number; limits: WindowLimits }): number {
  if (!o.boat) return 1;
  const coast = Number(!o.goRound) + Number(o.clearance !== DEFAULT_CLEARANCE_NM);
  // At a fixed speed the rest is neither shown nor used
  if (o.prefs.calc === 'fixed') return 1 + coast;
  const byHand = !livedOn(o.prefs) && bestCrew(o.prefs.efficiency) === null;
  const limits = readyMade(o.limits) ? 0 : Number(differing(o.limits, DEFAULT_WINDOW_LIMITS, ['windMin', 'windMax', 'gustMax', 'waveMax', 'daylightOnly']) > 0);
  return coast + limits + Number(byHand) + Number(o.prefs.stepMin !== DEFAULT_STEP_MIN) + differing<ProSettings>(o.prefs, DEFAULT_PRO, proKeys(o.prefs));
}

export function defaultRoutePrefs(p: PolarPrefs): PolarPrefs {
  const pro = Object.fromEntries(proKeys(p).map((k) => [k, DEFAULT_PRO[k]])) as Partial<ProSettings>;
  return { ...p, ...pro, calc: 'polar', stepMin: DEFAULT_STEP_MIN, ...(!livedOn(p) && bestCrew(p.efficiency) === null ? { efficiency: DEFAULT_EFFICIENCY } : {}) };
}
