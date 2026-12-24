/**
 * Key of the chart view: the depth colours, what the depths are worth at this scale, the safety
 * wording, and the switch for the wind arrows. It takes the place of the weather legend. It folds: a phone
 * and large text start with its name, its switch and what the chart is not.
 */
import { L, LOCALE } from '../i18n';
import type { AppContext } from '../app';
import type { ChartOverlays, DepthState } from '../layers/chart-overlays';
import { DEPTH_TOKENS } from '../layers/chart-tiles';
import { markStore } from '../layers/marks/store';
import { isChart } from '../layers/registry';
import { h, icon } from './dom';
import { ICONS } from './icons';

/** Always on screen with the chart; the rest of the warning opens with the key. */
const NOT_OFFICIAL = L('Aide, pas une carte marine officielle.', 'An aid, not an official nautical chart.');
const RISKS = L('Peut indiquer de l’eau là où ça découvre. Marée non comprise.', 'May show water where it dries. Tide not included.');
export const CHART_WARNING = `${NOT_OFFICIAL} ${RISKS}`;
/** From this size of text on (150 %), the open key would hide the chart it explains. */
const LARGE_TEXT_PX = 24;
const BANDS = [L('découvre', 'dries'), '0-2', '2-5', '5-10', '10-20', L('+ de 20', 'over 20')];
const km = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 1 });

const spacingNote = (every: string) => L(`Un point tous les ${every} : une roche peut manquer, et les chenaux étroits n’ont pas de chiffre. Zéro : plus basse mer astronomique (LAT).`, `One point every ${every}: a rock may be missing, and narrow channels have no figure. Zero: lowest astronomical tide (LAT).`);

/** What to know about the depths on screen, in one or two sentences. */
export function depthNote(s: DepthState): string {
  switch (s.kind) {
    case 'ok':
      return spacingNote(s.spacingM < 1000 ? `${s.spacingM} m` : `${km.format(s.spacingM / 1000)} km`);
    case 'far':
      return L('Rapprochez-vous pour voir les profondeurs.', 'Zoom in to see the depths.');
    case 'close':
      return L(`Profondeurs masquées à cette échelle : un point tous les ${s.spacingM} m ne suffit pas pour un port ou une passe.`, `Depths are hidden at this scale: one point every ${s.spacingM} m is not enough for a harbour or a narrow entrance.`);
    case 'none':
      return L('Pas de profondeurs ici : la source couvre les mers d’Europe et une partie des Antilles.', 'No depths here: the source covers the seas of Europe and part of the Caribbean.');
    case 'error':
      return L('Profondeurs indisponibles pour le moment. Elles demandent une connexion.', 'Depths unavailable at the moment. They need a connection.');
    case 'loading':
      return L('Chargement des profondeurs…', 'Loading the depths…');
    case 'off':
      return L('Profondeurs masquées (menu Couches).', 'Depths hidden (Layers menu).');
  }
}

const day = new Intl.DateTimeFormat(LOCALE, { dateStyle: 'long', timeZone: 'UTC' });

/** What to know about the sea marks on screen; empty when they are the live ones. */
export function marksNote({ marks }: DepthState): string {
  if (marks === 'saved') return L(`Balises enregistrées sur l’appareil : © OpenStreetMap, ${day.format(new Date(markStore.date))}. Il peut en manquer.`, `Marks saved on the device: © OpenStreetMap, ${day.format(new Date(markStore.date))}. Some may be missing.`);
  if (marks === 'missing') return L('Balises, phares et dangers manquants ici : pas de connexion, et rien d’enregistré.', 'Marks, lights and dangers missing here: no connection, and nothing saved.');
  return '';
}

/** What to know about the coastline on screen; empty when it is drawn at the detail the scale asks for. */
export function coastNote({ coast }: DepthState): string {
  if (coast === 'late') return L('Zone grise : la carte n’est pas encore arrivée. Ce gris n’est ni la terre ni la mer. Elle s’affichera dès qu’elle sera là.', 'Grey area: the chart has not arrived yet. This grey is neither land nor sea. It will show as soon as it is here.');
  if (coast === 'none') return L('Zone grise : pas de carte ici (ni connexion, ni zone enregistrée). Ce gris n’est ni la terre ni la mer.', 'Grey area: no chart here (no connection, and no saved area). This grey is neither land nor sea.');
  if (coast === 'coarse') return L('Carte peu détaillée ici : cet endroit n’est pas enregistré à cette échelle. Trait de côte approximatif, des îles et des roches peuvent manquer.', 'Chart with little detail here: this place is not saved at this scale. The coastline is approximate; islands and rocks may be missing.');
  return '';
}

export class ChartKey {
  readonly el: HTMLElement;

  constructor(ctx: Pick<AppContext, 'store' | 'announce'>, overlays: Pick<ChartOverlays, 'subscribe'>) {
    const wind = h('input', {
      type: 'checkbox',
      role: 'switch',
      onchange: () => {
        ctx.store.update({ arrows: wind.checked });
        ctx.announce(wind.checked ? L('Flèches de vent affichées.', 'Wind arrows shown.') : L('Flèches de vent masquées.', 'Wind arrows hidden.'));
      }
    });
    const scale = h(
      'ol.chart-key__scale',
      { 'aria-label': L('Profondeurs en mètres, par couleur', 'Depths in metres, by colour') },
      BANDS.map((label, i) => h('li', null, h('span.chart-key__swatch', { 'aria-hidden': 'true', style: { background: `var(${DEPTH_TOKENS[i]})` } }), h('span', null, label)))
    );
    const note = h('p.chart-key__note', { role: 'status' });
    const marks = h('p.chart-key__marks', { role: 'status', hidden: true });
    const coast = h('p.chart-key__coast', { role: 'status', hidden: true });
    const windSwitch = h('label.switch.chart-key__wind', null, wind, h('span.switch__track', { 'aria-hidden': 'true' }), h('span', null, L('Vent', 'Wind')));
    const more = h('span.chart-key__more', null, ` ${RISKS}`);
    const toggle = h('button.chart-key__toggle', { type: 'button', 'data-testid': 'chart-key-toggle', onclick: () => fold(toggle.getAttribute('aria-expanded') === 'true') }, h('span', null, L('Profondeurs', 'Depths'), h('span.chart-key__unit', null, ' (m)')), icon(ICONS.chevron));
    const fold = (on: boolean) => {
      toggle.setAttribute('aria-expanded', String(!on));
      this.el.classList.toggle('is-folded', on);
      more.hidden = on;
    };
    this.el = h(
      'section.chart-key.surface',
      { 'aria-label': L('Légende de la carte', 'Chart key') },
      h('div.chart-key__head', null, h('h2.chart-key__title', null, toggle), windSwitch),
      scale,
      coast,
      note,
      marks,
      h('p.chart-key__warning', null, NOT_OFFICIAL, more)
    );
    const root = document.documentElement;
    fold(root.hasAttribute('data-compact') || parseFloat(getComputedStyle(root).fontSize) >= LARGE_TEXT_PX);
    // The credits of the map stand beside the key or above its row: they need the size of both
    if (typeof ResizeObserver !== 'undefined') {
      const size = new ResizeObserver(() => {
        const row = this.el.parentElement;
        if (row) size.observe(row);
        root.style.setProperty('--chart-key-w', `${this.el.offsetWidth}px`);
        root.style.setProperty('--chart-foot-h', `${row?.offsetHeight ?? 0}px`);
      });
      size.observe(this.el);
    }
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
      const said = marksNote(s);
      if (marks.textContent !== said) marks.textContent = said;
      marks.hidden = !said;
      const coarse = coastNote(s);
      if (coast.textContent !== coarse) coast.textContent = coarse;
      coast.hidden = !coarse;
      scale.hidden = s.kind !== 'ok' && s.kind !== 'loading';
      // With no colours to explain, the reason is what the key has to say, folded or not
      this.el.toggleAttribute('data-no-depths', scale.hidden);
    });
  }
}
