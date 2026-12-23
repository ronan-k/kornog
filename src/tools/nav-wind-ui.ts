/** The wind alert of the navigation: its switch, the limits that apply and whose they are, others for this outing. */
import { L } from '../i18n';
import { h } from '../ui/dom';
import { windFromLimits, windRuleText, type OwnWind, type WindRule } from './nav-wind';

const [MIN, MAX] = [1, 100];

export interface WindAlertState {
  on: boolean;
  rule: WindRule;
}

export function createWindAlert(read: () => WindAlertState, change: { on: (on: boolean) => void; own: (own: OwnWind | null) => void }): { el: HTMLElement; update: () => void } {
  const toggle = h('input', { type: 'checkbox', role: 'switch' });
  const label = h('span');
  const from = h('p.nav-hud__note', { 'data-testid': 'nav-wind-from' });
  toggle.addEventListener('change', () => change.on(toggle.checked));

  const choice = (text: string) => {
    const input = h('input', { type: 'radio', name: 'nav-wind-limits' });
    const words = h('span', null, text);
    return { input, words, el: h('label.nav-hud__check', null, input, words) };
  };
  const mine = choice(L('Mes limites', 'My limits'));
  const apart = choice('');
  const field = (text: string) => {
    const input = h('input.input', { type: 'number', inputmode: 'decimal', min: String(MIN), max: String(MAX), step: '1' });
    return { input, el: h('label.nav-hud__field', null, input, text) };
  };
  const wind = field(L('Vent (nd)', 'Wind (kn)'));
  const gust = field(L('Rafales (nd)', 'Gusts (kn)'));
  const fields = h('div.nav-hud__fields', null, wind.el, gust.el);

  const setApart = (windKn: number, gustKn: number) => change.own({ windKn, gustKn, seenMs: Date.now() });
  mine.input.addEventListener('change', () => mine.input.checked && change.own(null));
  apart.input.addEventListener('change', () => {
    const { rule } = read();
    if (apart.input.checked) setApart(Math.round(rule.windKn), Math.round(rule.gustKn));
  });
  for (const key of ['windKn', 'gustKn'] as const) {
    const { input } = key === 'windKn' ? wind : gust;
    input.addEventListener('change', () => {
      const { rule } = read();
      const v = Number(input.value.replace(',', '.'));
      if (input.value.trim() && v >= MIN && v <= MAX) setApart(key === 'windKn' ? v : rule.windKn, key === 'gustKn' ? v : rule.gustKn);
      else input.value = String(rule[key]);
    });
  }

  const el = h(
    'div.nav-hud__wind-alert',
    { 'data-testid': 'nav-wind-alert' },
    h('label.switch', null, toggle, h('span.switch__track', { 'aria-hidden': 'true' }), label),
    from,
    h('details.nav-hud__settings', null, h('summary', null, L('Changer les limites', 'Change the limits')), h('div.nav-hud__fields', { role: 'radiogroup', 'aria-label': L('Limites de l’alerte vent', 'Limits of the wind alert') }, mine.el, apart.el), fields)
  );

  const put = (input: HTMLInputElement, v: number) => {
    // Never under the fingers of who is typing
    if (document.activeElement !== input) input.value = String(v);
  };
  const update = () => {
    const { on, rule } = read();
    const own = rule.from === 'outing' || rule.from === 'kept';
    toggle.checked = on;
    const said = windRuleText(rule, on);
    if (label.textContent !== said) label.textContent = said;
    const whose = windFromLimits(rule);
    if (from.textContent !== whose) from.textContent = whose;
    from.hidden = !on;
    mine.input.checked = !own;
    apart.input.checked = own;
    apart.words.textContent = rule.from === 'kept' ? L('Le seuil choisi ici', 'The threshold chosen here') : L('D’autres pour cette sortie', 'Others for this outing');
    fields.hidden = !own;
    if (own) {
      put(wind.input, rule.windKn);
      put(gust.input, rule.gustKn);
    }
  };
  return { el, update };
}
