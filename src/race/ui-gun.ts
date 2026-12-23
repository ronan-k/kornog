/** The gun in words: on the line within the GPS error, or not seen. What may be, never what the committee decided. */
import { L } from '../i18n';
import type { GunDoubt } from './gun';
import type { RaceData } from './store';
import { num } from './ui-parts';

const margin = (sigmaM: number) => `±${num(Math.max(1, sigmaM))} m`;
const X = L('Guettez le pavillon X.', 'Watch for flag X.');
const onLine = (g: GunDoubt & { kind: 'line' }) => L(`Sur la ligne au coup de canon, ${margin(g.sigmaM)} : peut-être au-dessus.`, `On the line at the gun, ${margin(g.sigmaM)}: may be over early.`);

/** While flag X may still fly. */
export function gunText(g: GunDoubt): string {
  if (g.kind === 'line') return `${onLine(g)} ${X}`;
  return `${g.over ? L('Vous êtes côté parcours, position au coup de canon inconnue : peut-être au-dessus.', 'You are on the course side, position at the gun unknown: may be over early.') : L('Position au coup de canon inconnue : peut-être au-dessus.', 'Position at the gun unknown: may be over early.')} ${X}`;
}

/** After the race. */
export const gunReview = (g: GunDoubt): string => (g.kind === 'line' ? `${onLine(g)} ${L('Seul le comité le sait.', 'Only the race committee knows.')}` : L('Position au coup de canon inconnue : Kornog ne peut pas dire si vous étiez au-dessus.', 'Position at the gun unknown: Kornog cannot tell whether you were over early.'));

/** When she started: a crossing seen, one worked out across a silence, or the signal itself for a boat already on the line. */
export function startTiming(d: RaceData): { atGun: boolean; text: string } | null {
  if (d.startedAt === null || d.timer.gunAt === null) return null;
  const s = num((d.startedAt - d.timer.gunAt) / 1000);
  if (d.startedAt === d.timer.gunAt) return { atGun: true, text: L('compté au signal', 'timed at the signal') };
  const about = d.atGun?.between && !d.atGun.back;
  return { atGun: false, text: about ? L(`environ ${s} s après le signal`, `about ${s} s after the signal`) : L(`${s} s après le signal`, `${s} s after the signal`) };
}

/** The same in a sentence, for the clock band. */
export function startSentence(d: RaceData, doubt: GunDoubt | null): string {
  const t = startTiming(d);
  if (!t) return L('Course lancée', 'Race under way');
  if (!t.atGun) return L(`Ligne coupée ${t.text}`, `Line crossed ${t.text}`);
  return `${L('Départ', 'Start')} ${t.text}${doubt?.kind === 'line' ? `, ${margin(doubt.sigmaM)}` : ''}`;
}
