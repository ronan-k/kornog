/**
 * The next days side by side, each with one word and its wind by day: « est-ce que je sors samedi ? »
 * is read without a scroll, and a tap shows the day. The words and the wind come from `day-outlook`,
 * as everywhere else.
 */
import { L } from '../i18n';
import { formatNumber, formatValue, unitLabel, type UnitPrefs } from '../data/units';
import { h, uid } from '../ui/dom';
import { formatDay } from './charts';
import { turnText, type DayOutlook } from './day-outlook';

export interface DaysAheadOptions {
  prefs: UnitPrefs;
  /** Local day of now: named « Auj. ». */
  today: string;
  /** The day on screen; undefined where a tap opens the day elsewhere. */
  picked?: string;
  /** False while the sea is unknown: the wind is told, and nothing is judged. */
  judged: boolean;
  onPick: (d: DayOutlook) => void;
}

/** « 4–6 », in the sailor's unit; one number when they round to the same. */
export function windRange(wind: [number, number], prefs: UnitPrefs): string {
  const [lo, hi] = wind.map((v) => formatNumber(v, 'speed', prefs));
  return lo === hi ? hi : `${lo}–${hi}`;
}

function inWords(d: DayOutlook, name: string, o: DaysAheadOptions): string {
  const from = turnText(d.dirs);
  const wind = d.wind ? L(`Vent de jour ${windRange(d.wind, o.prefs)} ${unitLabel('speed', o.prefs)}`, `Wind by day ${windRange(d.wind, o.prefs)} ${unitLabel('speed', o.prefs)}`) : L('Vent inconnu', 'Wind unknown');
  const dir = from ? L(`, ${/^[OE]/.test(from) ? 'd’' : 'de '}${from}`, `, from ${from}`) : '';
  const gust = d.gust === null ? L(', rafales inconnues', ', gusts unknown') : L(`, rafales ${formatValue(d.gust, 'speed', o.prefs)}`, `, gusts ${formatValue(d.gust, 'speed', o.prefs)}`);
  const verdict = o.judged ? L(` : ${[d.word, d.tail].filter(Boolean).join(', ')}`, `: ${[d.word, d.tail].filter(Boolean).join(', ')}`) : '';
  return `${name}${verdict}. ${wind}${dir}${gust}.`.replace(/\u00a0|\u202f/g, ' ');
}

/** One word in a column of 44 px; the full words are in the name of the button. */
const BRIEF: Partial<Record<DayOutlook['kind'], string>> = { calm: L('calme', 'calm'), danger: L('fort', 'strong'), short: L('court', 'short') };

export function daysAhead(days: DayOutlook[], o: DaysAheadOptions): HTMLElement {
  const id = uid('days-ahead');
  return h(
    'section.days-ahead',
    { 'aria-labelledby': id },
    h('p.days-ahead__title', { id }, h('strong', null, L('Jours suivants', 'Next days')), L(`, vent de jour en ${unitLabel('speed', o.prefs)}`, `, wind by day in ${unitLabel('speed', o.prefs)}`)),
    h(
      'ol.days-ahead__list',
      null,
      days.map((d) => {
        const name = d.day === o.today ? L('Auj.', 'Today') : formatDay(Date.parse(`${d.day}T12:00:00Z`) / 1000, 'UTC');
        return h(
          'li',
          null,
          h(
            'button.days-ahead__day',
            { type: 'button', dataset: { kind: o.judged ? d.kind : 'wind' }, 'aria-label': inWords(d, name, o), 'aria-pressed': o.picked === undefined ? undefined : String(d.day === o.picked), onclick: () => o.onPick(d) },
            h('span.days-ahead__name', null, name),
            o.judged ? h('span.days-ahead__word', null, BRIEF[d.kind] ?? d.word) : null,
            o.judged && d.tail ? h('span.days-ahead__tail', null, d.tail) : null,
            h('span.days-ahead__wind', null, d.wind ? windRange(d.wind, o.prefs) : '?')
          )
        );
      })
    )
  );
}
