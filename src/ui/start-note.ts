/**
 * What the start is waiting for, in words, over the empty map: nothing on a fast network, then the
 * part being loaded, then what already works without it.
 */
import { L } from '../i18n';
import { h } from './dom';

const SHOW_MS = 500;
const SLOW_MS = 8000;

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
    if (!this.el.hidden) this.el.textContent = this.slow ? L(`${this.text} Connexion lente : vous pouvez déjà chercher un lieu.`, `${this.text} Slow connection: you can already search for a place.`) : this.text;
  }
}
