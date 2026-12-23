/**
 * Weather view without a connection: where the basemap has no tile, the colours of the field go on
 * with no coastline over them, and a sailor cannot tell the sea from the land. The chart view paints
 * those places grey and says so in its key; this note says it over the weather.
 */
import { L } from '../i18n';
import type { AppContext } from '../app';
import type { ChartOverlays, DepthState } from '../layers/chart-overlays';
import { isChart } from '../layers/registry';
import { h } from './dom';

/** What to know about the coastline under the weather colours; empty when it is drawn as the scale asks. */
export function weatherCoastNote({ coast }: Pick<DepthState, 'coast'>): string {
  if (coast === 'late') return L('Fond de carte pas encore arrivé\u00a0: côtes et îles ne sont pas dessinées. Il s’affichera dès qu’il sera là.', 'The base map has not arrived yet: coasts and islands are not drawn. It will show as soon as it is here.');
  if (coast === 'none') return L('Pas de fond de carte ici (ni connexion, ni zone enregistrée)\u00a0: côtes et îles ne sont pas dessinées sous les couleurs.', 'No base map here (no connection, and no saved area): coasts and islands are not drawn under the colours.');
  if (coast === 'coarse') return L('Fond de carte peu détaillé ici (pas enregistré à cette échelle)\u00a0: trait de côte approximatif, des îles peuvent manquer.', 'Base map with little detail here (not saved at this scale): the coastline is approximate; islands may be missing.');
  return '';
}

export class CoastGapNote {
  readonly el: HTMLElement;

  constructor(ctx: Pick<AppContext, 'store'>, overlays: Pick<ChartOverlays, 'subscribe'>) {
    this.el = h('p.model-note.coast-gap.surface', { hidden: true, role: 'status' });
    let said = '';
    const show = () => {
      const text = isChart(ctx.store.get().layer) ? '' : said;
      if (this.el.textContent !== text) this.el.textContent = text;
      this.el.hidden = !text;
    };
    overlays.subscribe((s) => {
      said = weatherCoastNote(s);
      show();
    });
    ctx.store.on(['layer'], show);
  }
}
