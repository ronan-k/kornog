/** The three ways to question the models, under the « Modèles » tab: one at a time, each with what it is for. */
import { L } from '../i18n';
import type { PanelTab } from '../state/store';
import { h, uid } from '../ui/dom';

const VIEWS: { id: PanelTab; label: string; use: string }[] = [
  { id: 'models', label: L('Comparaison', 'Comparison'), use: L('Plusieurs modèles côte à côte : s’ils sont d’accord, la prévision est plus sûre.', 'Several models side by side: if they agree, the forecast is more certain.') },
  { id: 'ensembles', label: 'Ensembles', use: L('Un même modèle calculé plusieurs fois : la chance de dépasser vos seuils.', 'One model run many times: the chance of passing your thresholds.') },
  { id: 'sounding', label: L('Sondage', 'Sounding'), use: L('L’air en altitude au-dessus du lieu : température, humidité et vent.', 'The air above the place: temperature, humidity and wind.') }
];

export function createModelsChoice(pick: (view: PanelTab) => void): { el: HTMLElement; show: (view: PanelTab) => void } {
  const useId = uid('models-use');
  const use = h('p.models-choice__use.small.muted', { id: useId });
  const buttons = VIEWS.map((v) => h('button', { type: 'button', 'aria-pressed': 'false', dataset: { choice: v.id }, onclick: () => pick(v.id) }, v.label));
  const el = h('div.models-choice', null, h('div.segmented', { role: 'group', 'aria-label': L('Interroger les modèles', 'Question the models'), 'aria-describedby': useId }, buttons), use);
  return {
    el,
    show: (view) => {
      for (const b of buttons) b.setAttribute('aria-pressed', String(b.dataset.choice === view));
      use.textContent = VIEWS.find((v) => v.id === view)?.use ?? '';
    }
  };
}
