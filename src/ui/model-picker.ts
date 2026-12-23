/**
 * Model chip and picker. The chip says which model draws the map, its grid and how old the run is;
 * the picker lists every model of the layer's kind with its coverage and whether it can show the
 * current layer, so an unavailable choice explains itself instead of failing silently.
 */
import { L } from '../i18n';
import type { AppContext } from '../app';
import { resolveSource } from '../data/availability';
import { MODELS, KIND_LABELS, modelCovers, pickerGroups, type ModelInfo } from '../data/catalogue';
import { formatHorizonEnd, ofModel } from '../data/horizon';
import type { MapStatus, WeatherController } from '../layers/controller';
import { getLayer, layerVariable } from '../layers/registry';
import { h, icon, uid } from './dom';
import { ICONS } from './icons';

export function runAge(run: Date, now = new Date()): string {
  const hours = Math.max(0, Math.round((now.getTime() - run.getTime()) / 3_600_000));
  return hours < 1 ? L('il y a moins d’une heure', 'less than an hour ago') : L(`il y a ${hours} h`, `${hours} h ago`);
}

const utcHour = (d: Date) => `${String(d.getUTCHours()).padStart(2, '0')} UTC`;

export class ModelPicker {
  readonly chip: HTMLButtonElement;
  readonly dialog: HTMLDialogElement;
  /** « AROME s’arrête le lun. 21 à 12:00 : affichage d’ARPEGE au-delà », shown only while switched. */
  readonly note: HTMLElement;
  private chipName: HTMLElement;
  private chipMeta: HTMLElement;
  private body: HTMLElement;
  private status: MapStatus | null = null;
  private seq = 0;
  private chipHint: HTMLElement;
  private unsubscribe: (() => void) | null = null;
  private compare: HTMLButtonElement | null = null;

  /** `side` 'b' is the right map of the split view: it picks the split model instead of the main one. */
  constructor(private ctx: AppContext, controller: WeatherController | null, private side: 'a' | 'b' = 'a') {
    this.chipName = h('span.model-chip__name');
    this.chipMeta = h('span.model-chip__meta');
    // The accessible name is the visible text plus a hidden hint, so voice control can use what is shown
    this.chipHint = h('span.sr-only');
    const title = side === 'b' ? L('Changer de modèle de prévision de droite', 'Change the forecast model on the right') : L('Changer de modèle de prévision', 'Change forecast model');
    this.chip = h('button.model-chip.surface', { type: 'button', 'aria-haspopup': 'dialog', title, 'data-testid': side === 'b' ? 'model-chip-b' : 'model-chip', onclick: () => this.openPicker() }, h('span.model-chip__text', null, this.chipName, this.chipMeta), icon(ICONS.chevron), this.chipHint);
    this.note = h('p.model-note.surface', { hidden: true, role: 'status', 'data-testid': 'model-switch-note' });
    const titleId = uid('models');
    this.body = h('div.picker__body');
    this.dialog = h(
      'dialog.picker',
      { 'aria-labelledby': titleId },
      h('div.dialog__head', null, h('h2', { id: titleId }, L('Modèle de prévision', 'Forecast model')), h('button.btn.btn--icon', { type: 'button', 'aria-label': L('Fermer', 'Close'), onclick: () => this.dialog.close() }, icon(ICONS.close))),
      this.body
    );
    this.dialog.addEventListener('click', (e) => {
      if (e.target === this.dialog) this.dialog.close();
    });
    if (controller) this.setController(controller);
  }

  /** Follow another controller (the split view's right map comes and goes). */
  setController(controller: WeatherController | null): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.status = null;
    if (!controller) return;
    this.unsubscribe = controller.subscribe((s) => {
      this.status = s;
      this.renderChip();
    });
  }

  private renderChip() {
    const s = this.status;
    if (!s) return;
    const sw = s.switched;
    this.chipName.textContent = sw ? `${sw.from.short} → ${sw.to.short}` : s.model.short + (s.model.ai ? L(' (IA)', ' (AI)') : '');
    this.chip.classList.toggle('is-switched', Boolean(sw));
    this.note.hidden = !sw;
    this.note.textContent = sw ? L(`${sw.from.short} s’arrête le ${formatHorizonEnd(sw.end)} : affichage ${ofModel(sw.to.short)} au-delà`, `${sw.from.short} ends on ${formatHorizonEnd(sw.end)}: ${sw.to.short} is shown beyond that`) : '';
    const step = s.steps[s.stepIndex];
    if (s.kind === 'unavailable') this.chipMeta.textContent = L('indisponible ici', 'unavailable here');
    else if (step) this.chipMeta.textContent = L(`prévision de ${utcHour(step.run)}, ${runAge(step.run)}`, `${utcHour(step.run)} run, ${runAge(step.run)}`);
    else this.chipMeta.textContent = s.model.resolution;
    const change = this.side === 'b' ? L('changer de modèle de droite', 'change the model on the right') : L('changer de modèle', 'change model');
    this.chipHint.textContent = sw ? L(` (modèle choisi : ${sw.from.label}, affiché : ${sw.to.label}) : ${change}`, ` (chosen model: ${sw.from.label}, shown: ${sw.to.label}): ${change}`) : L(` (${s.model.label}) : ${change}`, ` (${s.model.label}): ${change}`);
  }

  /** « Comparer deux modèles », first in the dialog. */
  offerCompare(toggle: () => void): void {
    this.compare = h('button.btn.picker__compare', { type: 'button', onclick: () => {
      this.dialog.close();
      toggle();
    } }, icon(ICONS.split), L('Comparer deux modèles', 'Compare two models'));
  }

  openPicker(): void {
    this.render();
    this.dialog.showModal();
    (this.body.querySelector('[aria-checked="true"]') as HTMLElement | null)?.focus();
  }

  private render() {
    const seq = ++this.seq;
    const state = this.ctx.store.get();
    const layer = getLayer(state.layer)!;
    const kind = layer.kind;
    const variable = layerVariable(layer, state.level);
    const current = this.side === 'b' && state.split ? state.split.model : state.models[kind];
    const models = MODELS.filter((m) => m.kind === kind);
    const covers = (m: ModelInfo) => modelCovers(m, state.lon, state.lat);
    // Météo-France (AROME, then ARPEGE) first, then global, AI and regional models
    const groups = pickerGroups(models, covers).map((g): [string, ModelInfo[]] => [g.title, g.models]);
    const rows = new Map<string, HTMLElement>();
    const sections = groups
      .map(([title, list]) =>
        h(
          'section.picker__group',
          null,
          h('h3', null, title),
          h(
            'div.picker__list',
            { role: 'radiogroup', 'aria-label': title },
            list.map((m) => {
              const state = h('span.picker__state', null, L('vérification…', 'checking…'));
              const row = h(
                'button.picker__row',
                {
                  type: 'button',
                  role: 'radio',
                  'aria-checked': String(m.id === current),
                  onclick: () => {
                    const split = this.ctx.store.get().split;
                    if (this.side === 'b' && split) this.ctx.store.update({ split: { ...split, model: m.id } });
                    else this.ctx.store.update({ models: { ...this.ctx.store.get().models, [kind]: m.id } });
                    this.ctx.announce(L(`Modèle : ${m.label}`, `Model: ${m.label}`));
                    this.dialog.close();
                    if (m.region && !covers(m) && this.ctx.map) {
                      const [w, s, e, n] = m.region;
                      this.ctx.map.fitBounds([w, s, e, n], { padding: 40, duration: this.ctx.settings.reducedMotion() ? 0 : 800 });
                    }
                  }
                },
                h('span.picker__name', null, m.label, m.ai ? h('span.badge', null, L('IA', 'AI')) : null),
                h('span.picker__meta', null, `${m.provider}, ${m.resolution}${m.regionLabel ? `, ${m.regionLabel}` : m.region ? '' : L(', monde', ', worldwide')}`),
                state
              );
              rows.set(m.id, state);
              return row;
            })
          )
        )
      );
    this.body.replaceChildren(
      h('p.muted.small', null, L(`Couche « ${layer.label} », ${KIND_LABELS[kind].toLowerCase()}. Chaque modèle indique s’il fournit cette couche en ce moment.`, `Layer “${layer.label}”, ${KIND_LABELS[kind].toLowerCase()}. Each model says whether it provides this layer at the moment.`)),
      ...(this.compare ? [this.compare] : []),
      ...sections
    );
    // Availability is checked against what each model publishes now
    for (const m of models) {
      void resolveSource(this.ctx.runs, m, variable).then((r) => {
        if (seq !== this.seq) return;
        const el = rows.get(m.id);
        if (!el) return;
        const row = el.parentElement as HTMLButtonElement;
        if (r.ok) {
          const steps = r.source.runs.steps;
          const days = Math.round((steps[steps.length - 1].time.getTime() - steps[0].time.getTime()) / 86_400_000);
          const [at, age] = [utcHour(r.source.runs.latest.reference), runAge(r.source.runs.latest.reference)];
          el.textContent = L(`${days} jours, prévision de ${at} (${age})`, `${days} ${days === 1 ? 'day' : 'days'}, ${at} run (${age})`);
          row.classList.remove('is-unavailable');
        } else {
          el.textContent = r.reason === 'network' ? L('connexion impossible', 'cannot connect') : r.reason === 'no-data' ? L('cartes non publiées en ce moment', 'maps not published at the moment') : L('ne fournit pas cette couche', 'does not provide this layer');
          row.classList.add('is-unavailable');
          row.setAttribute('aria-description', el.textContent);
        }
      });
    }
  }
}
