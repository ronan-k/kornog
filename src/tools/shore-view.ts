/**
 * « Prévenir quelqu'un à terre »: a text the sailor sends by themself. Kornog sends nothing and keeps
 * no contact; the names typed stay on this device and never enter the link.
 */
import { L } from '../i18n';
import { safeStorage } from '../state/storage';
import { dialogShell } from '../ui/dialogs';
import { h, icon } from '../ui/dom';
import { ICONS } from '../ui/icons';
import type { ArrivalDoubt } from './arrival';
import { shoreText, zoneNote, type ShoreLeg } from './board-data';
import { loadBoat, saveBoat } from './boat-id';
import { frenchWaters } from './french-waters';
import type { LatLon } from './geo';
import { inputValue, readInput, utcOffset, zoneShort } from './route-time';
import '../styles/route-board.css';

const WHO_KEY = 'kornog.crew.v1';
const ALARM_MS = 3 * 3_600_000;

export interface ShoreContext {
  /** Null while no boat was chosen: a default is not named. */
  model: string | null;
  /** The way out, when this passage is the way back prepared from it. */
  outward?: ShoreLeg | null;
  from: string;
  to: string;
  stops: number;
  departureMs: number;
  etaMs: number;
  /** Set when a contrary stream takes the hour of arrival away: the hour of the alarm is then the sailor's to choose. */
  doubt?: ArrivalDoubt | null;
  /** The path followed, to know whose waters it crosses. */
  points: readonly LatLon[];
  /** Null when the route starts from the device's own position, which no link carries. */
  url: string | null;
}

function storedCrew(): string {
  try {
    return safeStorage()?.getItem(WHO_KEY) ?? '';
  } catch {
    return '';
  }
}

export function openShore(ctx: ShoreContext, back: HTMLElement | null): void {
  const waters = frenchWaters(ctx.points);
  /** The sailor, and perhaps the reader, live by another clock. */
  const away = zoneShort(ctx.departureMs);
  const who = h('input.input', { type: 'text', autocomplete: 'off', maxLength: 120, value: storedCrew() });
  const name = h('input.input', { type: 'text', autocomplete: 'off', maxLength: 40, value: loadBoat().name });
  const after = ctx.doubt ? ctx.departureMs : ctx.etaMs;
  const alarm = h('input.input', { type: 'datetime-local', value: ctx.doubt ? '' : inputValue(ctx.etaMs + ALARM_MS), min: inputValue(after) });
  const text = h('p.shore__text', { 'data-testid': 'shore-text' });
  const error = h('p.shore__error', { role: 'alert' });
  const said = h('p.shore__said', { role: 'status' });
  const canShare = 'share' in navigator && !!globalThis.matchMedia?.('(pointer: coarse)').matches;

  const copy = h('button.btn', { type: 'button', class: canShare ? undefined : 'btn--primary', onclick: () => void toClipboard() }, L('Copier le texte', 'Copy the text'));
  const send = canShare ? h('button.btn.btn--primary', { type: 'button', onclick: () => void toShareSheet() }, icon(ICONS.share), L('Envoyer…', 'Send…')) : null;

  const tell = (s: string) => {
    said.textContent = s;
  };
  async function toClipboard() {
    try {
      await navigator.clipboard.writeText(text.textContent!);
      tell(L('Texte copié : collez-le dans votre messagerie.', 'Text copied: paste it into your messages.'));
    } catch {
      tell(L('Le texte n’a pas pu être copié : sélectionnez-le ci-dessus.', 'The text could not be copied: select it above.'));
    }
  }
  async function toShareSheet() {
    try {
      await navigator.share({ text: text.textContent! });
    } catch (e) {
      // Closing the share sheet is not an error
      if ((e as { name?: string })?.name !== 'AbortError') tell(L('Le partage n’a pas marché : copiez le texte.', 'Sharing did not work: copy the text.'));
    }
  }

  const sync = () => {
    const at = readInput(alarm.value);
    const ok = at > after;
    error.textContent = ok ? '' : ctx.doubt ? L('L’arrivée n’est pas fiable : choisissez vous-même l’heure d’alerte, après le départ.', 'The arrival is not reliable: choose the time of the alarm yourself, after the departure.') : L('Choisissez une heure après l’arrivée prévue.', 'Choose a time after the expected arrival.');
    alarm.setAttribute('aria-invalid', String(!ok));
    text.hidden = !ok;
    copy.disabled = !ok;
    if (send) send.disabled = !ok;
    tell('');
    if (ok) text.textContent = shoreText({ ...ctx, who: who.value, boat: name.value, alarmMs: at, waters, zone: zoneNote(ctx.departureMs, waters) ?? (away ? utcOffset(ctx.departureMs) : null) });
  };
  for (const el of [who, name, alarm]) el.addEventListener('input', sync);
  who.addEventListener('change', () => {
    try {
      safeStorage()?.setItem(WHO_KEY, who.value.trim());
    } catch {
      // private mode: typed again next time
    }
  });
  // The same name as in the distress call; an empty field here must not erase it there
  name.addEventListener('change', () => {
    if (name.value.trim()) saveBoat({ ...loadBoat(), name: name.value.trim() });
  });
  sync();

  const dialog = dialogShell(
    L('Prévenir quelqu’un à terre', 'Tell someone ashore'),
    h('p.shore__note', null, L('Kornog n’envoie rien et ne garde aucun contact : c’est vous qui envoyez ce texte. Prévenez aussi à l’arrivée.', 'Kornog sends nothing and keeps no contact: you send this text yourself. Tell them when you arrive, too.')),
    h('label.field', null, L('Qui est à bord (facultatif)', 'Who is on board (optional)'), who),
    h('label.field', null, L('Nom du bateau (facultatif)', 'Name of the boat (optional)'), name),
    ctx.model ? null : h('p.shore__note', null, L('Vous n’avez pas choisi de bateau : aucun modèle n’est écrit. Donnez son nom, ou choisissez-le dans l’itinéraire.', 'You have not chosen a boat: no model is written. Give its name, or choose it in the route.')),
    h('label.field', null, L('Sans nouvelles, donner l’alerte à', 'With no news, raise the alarm at'), alarm, away && h('span.muted.small', null, L(`En ${away}`, `In ${away}`))),
    error,
    text,
    ctx.url ? null : h('p.shore__note', null, L('Le lien de la route n’est pas joint : elle part de votre position, qu’aucun lien ne contient.', 'The link to the route is not attached: it starts from your position, which no link carries.')),
    h('div.shore__actions', null, send, copy),
    said
  );
  dialog.classList.add('shore');
  // Escape closes the dialog, not the tool under it
  dialog.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') e.stopPropagation();
  });
  dialog.addEventListener('close', () => {
    dialog.remove();
    if (back?.isConnected) back.focus({ preventScroll: true });
  });
  document.body.append(dialog);
  dialog.showModal();
}
