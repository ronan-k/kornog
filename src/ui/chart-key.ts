/**
 * Key of the chart view: the depth colours, what the depths are worth at this scale, the safety
 * wording, and the switch for the wind arrows. It takes the place of the weather legend.
 */
import type { AppContext } from '../app';
import type { ChartOverlays, DepthState } from '../layers/chart-overlays';
import { DEPTH_TOKENS } from '../layers/chart-tiles';
import { isChart } from '../layers/registry';
import { h } from './dom';

export const CHART_WARNING = 'Aide, pas une carte marine officielle. Peut indiquer de l’eau là où ça découvre. Marée non comprise.';
const BANDS = ['découvre', '0-2', '2-5', '5-10', '10-20', '+ de 20'];
const km = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 1 });

/** What to know about the depths on screen, in one or two sentences. */
export function depthNote(s: DepthState): string {
  switch (s.kind) {
    case 'ok':
      return `Un point tous les ${s.spacingM < 1000 ? `${s.spacingM} m` : `${km.format(s.spacingM / 1000)} km`} : une roche peut manquer, et les chenaux étroits n’ont pas de chiffre. Zéro : plus basse mer astronomique (LAT).`;
    case 'far':
      return 'Rapprochez-vous pour voir les profondeurs.';
    case 'close':
      return `Profondeurs masquées à cette échelle : un point tous les ${s.spacingM} m ne suffit pas pour un port ou une passe.`;
    case 'none':
      return 'Pas de profondeurs ici : la source couvre les mers d’Europe et une partie des Antilles.';
    case 'error':
      return 'Profondeurs indisponibles pour le moment. Elles demandent une connexion.';
    case 'loading':
      return 'Chargement des profondeurs…';
    case 'off':
      return 'Profondeurs masquées (menu Couches).';
  }
}

export class ChartKey {
  readonly el: HTMLElement;

  constructor(ctx: Pick<AppContext, 'store' | 'announce'>, overlays: Pick<ChartOverlays, 'subscribe'>) {
    const wind = h('input', {
      type: 'checkbox',
      role: 'switch',
      onchange: () => {
        ctx.store.update({ arrows: wind.checked });
        ctx.announce(wind.checked ? 'Flèches de vent affichées.' : 'Flèches de vent masquées.');
      }
    });
    const scale = h(
      'ol.chart-key__scale',
      { 'aria-label': 'Profondeurs en mètres, par couleur' },
      BANDS.map((label, i) => h('li', null, h('span.chart-key__swatch', { 'aria-hidden': 'true', style: { background: `var(${DEPTH_TOKENS[i]})` } }), h('span', null, label)))
    );
    const note = h('p.chart-key__note', { role: 'status' });
    const windSwitch = h('label.switch.chart-key__wind', null, wind, h('span.switch__track', { 'aria-hidden': 'true' }), h('span', null, 'Vent'));
    this.el = h(
      'section.chart-key.surface',
      { 'aria-label': 'Légende de la carte marine' },
      h('div.chart-key__head', null, h('h2.chart-key__title', null, 'Profondeurs (m)'), windSwitch),
      scale,
      note,
      h('p.chart-key__warning', null, CHART_WARNING)
    );
    const root = document.documentElement;
    const sync = () => {
      const s = ctx.store.get();
      const chart = isChart(s.layer);
      wind.checked = s.arrows;
      this.el.hidden = !chart;
      root.toggleAttribute('data-chart', chart);
      root.toggleAttribute('data-chart-wind', chart && s.arrows);
    };
    ctx.store.on(['layer', 'arrows'], sync);
    sync();
    overlays.subscribe((s) => {
      note.textContent = depthNote(s);
      scale.hidden = s.kind !== 'ok' && s.kind !== 'loading';
      // With no colours to explain, the reason is what the key has to say, folded or not
      this.el.toggleAttribute('data-no-depths', scale.hidden);
    });
  }
}
