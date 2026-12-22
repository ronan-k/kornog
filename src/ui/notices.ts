/**
 * Notice centre: one place for errors, rate limits, invalid links, stale data and new runs.
 * Notices with the same id replace each other; a rate-limit notice counts down to its retry.
 */
import { L } from '../i18n';
import { RateLimitedError } from '../data/point-client';
import { h, icon } from './dom';
import { ICONS } from './icons';

export type NoticeKind = 'info' | 'warning' | 'error';

export interface NoticeAction {
  label: string;
  run: () => void;
}

export interface Notice {
  id: string;
  kind: NoticeKind;
  text: string;
  actions?: NoticeAction[];
  /** Auto-dismiss after ms (info notices default to 6 s; others stay). */
  timeout?: number;
  /** Count down to this timestamp, appending "(réessai dans N s)". */
  until?: number;
}

export class Notices {
  readonly el: HTMLElement;
  private items = new Map<string, { notice: Notice; node: HTMLElement; timer?: ReturnType<typeof setTimeout>; tick?: ReturnType<typeof setInterval> }>();

  constructor() {
    this.el = h('div.notices', { role: 'region', 'aria-label': 'Notifications', 'aria-live': 'polite' });
  }

  show(notice: Notice): void {
    this.dismiss(notice.id);
    const text = h('span.notice__text', null, notice.text);
    const node = h(
      'div.notice',
      { class: `notice--${notice.kind}`, role: notice.kind === 'error' ? 'alert' : 'status', dataset: { id: notice.id } },
      icon(notice.kind === 'info' ? ICONS.info : ICONS.alert),
      text,
      ...(notice.actions ?? []).map((a) =>
        h('button.btn.btn--quiet.notice__action', {
          type: 'button',
          onclick: () => {
            this.dismiss(notice.id);
            a.run();
          }
        }, a.label)
      ),
      h('button.btn.btn--icon.notice__close', { type: 'button', 'aria-label': L('Fermer la notification', 'Close the notification'), onclick: () => this.dismiss(notice.id) }, icon(ICONS.close))
    );
    this.el.append(node);
    const entry: { notice: Notice; node: HTMLElement; timer?: ReturnType<typeof setTimeout>; tick?: ReturnType<typeof setInterval> } = { notice, node };
    const timeout = notice.timeout ?? (notice.kind === 'info' ? 6000 : 0);
    if (timeout > 0) entry.timer = setTimeout(() => this.dismiss(notice.id), timeout);
    if (notice.until) {
      const update = () => {
        const left = Math.max(0, Math.ceil((notice.until! - Date.now()) / 1000));
        text.textContent = left > 0 ? L(`${notice.text} Nouvel essai possible dans ${formatWait(left)}.`, `${notice.text} You can try again in ${formatWait(left)}.`) : L(`${notice.text} Vous pouvez réessayer.`, `${notice.text} You can try again.`);
        if (left === 0 && entry.tick) clearInterval(entry.tick);
      };
      update();
      entry.tick = setInterval(update, 1000);
    }
    this.items.set(notice.id, entry);
  }

  dismiss(id: string): void {
    const e = this.items.get(id);
    if (!e) return;
    clearTimeout(e.timer);
    clearInterval(e.tick);
    e.node.remove();
    this.items.delete(id);
  }

  has(id: string): boolean {
    return this.items.has(id);
  }

  /** Standard message for a refused point request. */
  rateLimited(err: RateLimitedError, retry?: () => void): void {
    this.show({
      id: 'rate-limit',
      kind: 'warning',
      text: err.local
        ? L('Kornog a atteint la part de l’offre gratuite d’Open-Meteo qu’il s’autorise pour cet appareil.', 'Kornog has reached the share of Open-Meteo’s free service that it allows itself for this device.')
        : L('Open-Meteo limite temporairement les requêtes depuis votre connexion.', 'Open-Meteo is temporarily limiting requests from your connection.'),
      until: Date.now() + err.retryAfterSeconds * 1000,
      actions: retry ? [{ label: L('Réessayer', 'Try again'), run: retry }] : undefined
    });
  }
}

export function formatWait(seconds: number): string {
  if (seconds < 60) return `${seconds} s`;
  const m = Math.ceil(seconds / 60);
  if (m < 60) return `${m} min`;
  return L(`${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}`, `${Math.floor(m / 60)} h ${m % 60} min`);
}
