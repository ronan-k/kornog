/**
 * « Niveau observé » : the height a tide gauge near the place reads now, against the predicted tide.
 * Absent away from a gauge, and when the gauge service does not answer: the tide above stands alone.
 */
import { L, LOCALE } from '../i18n';
import '../styles/observed.css';
import type { AppContext } from '../app';
import { STALE_AFTER_S } from '../data/observations';
import { predictedAt, tideGauges, type Gauge, type GaugeReading } from '../data/tide-gauges';
import { enclosedWater } from '../data/tides';
import { convert, unitLabel, type UnitPrefs } from '../data/units';
import { isOffline } from '../ui/offline-badge';
import { h, uid } from '../ui/dom';
import { age, clockTime, kilometres } from './observed';

/** The computed tide is given to within 30 cm: under that, a difference says nothing. */
const ACCURACY_M = 0.3;

export interface ObservedLevelDeps {
  client?: { near: (lat: number, lon: number) => Promise<GaugeReading | null> };
  predicted?: (gauge: Gauge, t: number) => number | null;
  clock?: () => number;
}

function metres(m: number, prefs: UnitPrefs, signed = false): string {
  const format = new Intl.NumberFormat(LOCALE, { minimumFractionDigits: 2, maximumFractionDigits: 2, signDisplay: signed ? 'exceptZero' : 'auto' });
  return `${format.format(convert(m, 'waveHeight', prefs))} ${unitLabel('waveHeight', prefs)}`;
}

export function createObservedLevel(ctx: AppContext, place: { lat: number; lon: number }, deps: ObservedLevelDeps = {}, tz = Intl.DateTimeFormat().resolvedOptions().timeZone): HTMLElement {
  const client = deps.client ?? tideGauges;
  const predicted = deps.predicted ?? predictedAt;
  const clock = deps.clock ?? Date.now;
  const titleId = uid('observed-level');
  const el = h('section.observed', { 'aria-labelledby': titleId, hidden: true });
  // Behind a sill or a barrage the gauge outside says nothing of the level here
  if (enclosedWater(place.lat, place.lon) || (ctx.connectivity && isOffline(ctx.connectivity))) return el;

  void client.near(place.lat, place.lon).then(
    (r) => {
      if (!r) return;
      const prefs = ctx.settings.get().units;
      const { gauge, km, last } = r;
      const ageS = Math.max(0, Math.floor(clock() / 1000) - last.time);
      const computed = predicted(gauge, last.time);
      const diff = computed === null ? null : last.level - computed;
      const off = diff === null ? '' : metres(Math.abs(diff), prefs);
      const meaning =
        diff === null
          ? null
          : Math.abs(diff) <= ACCURACY_M
            ? L('dans la marge du calcul (30 cm), rien à en conclure.', 'within the accuracy of the computed tide (30 cm), nothing to read into it.')
            : diff > 0
              ? L(`${off} plus haut que la marée calculée : surcote possible (pression basse, vent) ou erreur du calcul.`, `${off} above the computed tide: possible surge (low pressure, wind) or an error of the computation.`)
              : L(`${off} plus bas que la marée calculée : décote possible (pression haute, vent) ou erreur du calcul.`, `${off} below the computed tide: possibly lowered by high pressure or wind, or an error of the computation.`);
      el.append(
        h('h3.observed__title', { id: titleId }, L('Niveau observé', 'Observed water level')),
        h(
          'div.observed__body',
          null,
          h('p.observed__now', null, metres(last.level, prefs), h('span.observed__gusts', null, L('au-dessus du zéro des cartes', 'above chart datum'))),
          h(
            'p.observed__meta',
            null,
            h('span.observed__name', null, L(`Marégraphe ${gauge.name}`, `${gauge.name} tide gauge`)),
            ` · ${kilometres(km)} · ${age(ageS)} (${clockTime(last.time, tz)})`,
            ageS > STALE_AFTER_S ? h('span.observed__flag', null, L('Mesure ancienne', 'Old measure')) : null
          ),
          computed === null || diff === null ? null : h('p.observed__compare', null, L(`Marée calculée ${metres(computed, prefs)}. Écart ${metres(diff, prefs, true)} : `, `Computed tide ${metres(computed, prefs)}. Difference ${metres(diff, prefs, true)}: `), meaning),
          h(
            'p.observed__source',
            null,
            L('Mesure brute, non validée : ', 'Raw measure, not validated: '),
            h('a', { href: 'https://data.shom.fr/donnees/refmar', target: '_blank', rel: 'noopener' }, 'REFMAR (Shom)'),
            L(', Licence Ouverte 2.0.', ', Licence Ouverte 2.0.')
          )
        )
      );
      el.hidden = false;
    },
    // No answer, no block: the tide above stands alone
    () => undefined
  );
  return el;
}
