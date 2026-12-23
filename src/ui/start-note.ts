/**
 * What the map is waiting for, in a few words just above the timeline, out of the way of the map:
 * nothing on a fast network. At the start it names the part being loaded, then what already works
 * without it. Later, when the hour or the layer asked for is slow to come, it says that the map
 * still shows the one before.
 */
import { L } from '../i18n';
import type { MapStatus } from '../layers/controller';
import { h } from './dom';

const SHOW_MS = 500;
const SLOW_MS = 6000;
/** A change of hour or layer is usually there before this. */
const LATE_MS = 1000;

export class StartNote {
  readonly el = h('p.start-note.surface', { role: 'status', hidden: true });
  private text = L('Chargement du fond de carte…', 'Loading the base map…');
  private slow = false;
  private timers = [
    setTimeout(() => {
      this.el.hidden = false;
      this.paint();
    }, SHOW_MS),
    setTimeout(() => {
      this.slow = true;
      this.paint();
    }, SLOW_MS)
  ];

  say(text: string): void {
    this.text = text;
    this.paint();
  }

  done(): void {
    this.timers.forEach(clearTimeout);
    this.el.remove();
  }

  private paint(): void {
    if (!this.el.hidden) this.el.textContent = this.slow ? L(`${this.text} C’est plus long que d’habitude : vous pouvez déjà chercher un lieu.`, `${this.text} This is taking longer than usual: you can already search for a place.`) : this.text;
  }
}

type Shown = Pick<MapStatus, 'kind' | 'layer' | 'model' | 'steps' | 'stepIndex'>;

/** Says when the weather on screen is not the one asked for yet, which the timeline alone would hide. */
export class StillShownNote {
  readonly el = h('p.still-note.surface', { role: 'status', hidden: true });
  private shown: { layer: string; label: string; model: string; time: number } | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private pending = '';

  update(s: Shown): void {
    const time = s.steps[s.stepIndex]?.time.getTime() ?? NaN;
    if (s.kind === 'ready' || s.kind === 'unavailable' || (s.kind === 'error' && !s.steps.length)) {
      // Without a step no weather is drawn, and the map was emptied
      this.shown = s.kind === 'ready' && !Number.isNaN(time) ? { layer: s.layer.id, label: s.layer.label, model: s.model.id, time } : null;
      return this.hide();
    }
    const was = this.shown;
    if (!was || (was.layer === s.layer.id && was.model === s.model.id && was.time === time)) return this.hide();
    const text =
      was.layer !== s.layer.id
        ? L(`Encore à l’écran : ${was.label}`, `Still on screen: ${was.label}`)
        : was.model !== s.model.id
          ? L('Encore à l’écran : le modèle précédent', 'Still on screen: the previous model')
          : L('Encore à l’écran : l’heure précédente', 'Still on screen: the previous hour');
    if (!this.el.hidden) this.el.textContent = text;
    else {
      // The delay runs from the first change: a finger dragging along the hours does not reset it
      this.pending = text;
      this.timer ??= setTimeout(() => {
        this.el.hidden = false;
        this.el.textContent = this.pending;
      }, LATE_MS);
    }
  }

  private hide(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.el.hidden = true;
  }
}
