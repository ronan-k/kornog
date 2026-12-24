/**
 * The one question of a first opening: « D’où naviguez-vous ? ». Asked once, in the corner of the
 * map, and gone for good as soon as the user does anything else. Who came by the link of a route is
 * asked at a later visit, when no route is open.
 */
import { L } from '../i18n';
import type { AppContext } from '../app';
import type { HomePlace, HomePort } from '../state/home';
import type { KeyValueStorage } from '../state/storage';
import { createSearch, locateUser } from '../tools/search';
import { h, icon, uid } from './dom';
import { ICONS } from './icons';

const KEY = 'kornog.home-question.v1';
/** What counts as doing something else. Not the keyboard passing by: Tab has to cross the page. */
const ELSEWHERE = ['pointerdown', 'click', 'input', 'wheel'] as const;

export interface HomeQuestionOptions {
  home: HomePort;
  storage: KeyValueStorage | undefined;
  /** Name of a known place close to a position. */
  nameNear: (lat: number, lon: number) => string | null;
  onChosen: (home: HomePlace) => void;
  /** Something has the screen (tool, navigation, race): not the time to ask. */
  busy?: () => boolean;
}

export class HomeQuestion {
  readonly el: HTMLElement;
  private titleId = uid('home-question');

  constructor(
    private ctx: AppContext,
    private o: HomeQuestionOptions
  ) {
    this.el = h('section.home-question.surface', { 'aria-labelledby': this.titleId, hidden: true });
    this.el.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      this.leave();
    });
    ctx.store.on(['point'], (s) => {
      if (s.point) this.close();
    });
    // A route that comes by itself is no answer: the question waits for another visit
    ctx.store.on(['route'], (s) => {
      if (s.route) this.close(false);
    });
  }

  isOpen(): boolean {
    return !this.el.hidden;
  }

  /** At start: only when there is a point in asking, and somewhere to keep the answer. */
  askOnce(): void {
    const { storage, home } = this.o;
    const { point, route } = this.ctx.store.get();
    if (!storage || home.get() || point || route || this.o.busy?.()) return;
    try {
      if (storage.getItem(KEY) === 'seen') return;
      // Written at once: a storage that refuses would ask at every opening
      storage.setItem(KEY, 'pending');
      if (storage.getItem(KEY) !== 'pending') return;
    } catch {
      return;
    }
    this.show();
  }

  /** Asked for, from the settings. */
  open(): void {
    this.show();
    this.el.querySelector('input')?.focus();
  }

  /** Built when asked: a second search field, even hidden, would stand in the page for nothing. */
  private fill() {
    const { ctx } = this;
    const search = createSearch(ctx, { label: L('Chercher votre port', 'Search for your port'), placeholder: L('Votre port', 'Your port'), locate: false, onPick: (p) => this.choose(p) });
    const position = h('button.btn.btn--primary', { type: 'button', onclick: () => locateUser(ctx, position, (lat, lon) => this.choosePosition(lat, lon)) }, icon(ICONS.locate), L('Utiliser ma position', 'Use my position'));
    this.el.replaceChildren(
      h('h2.home-question__title', { id: this.titleId }, L('D’où naviguez-vous ?', 'Where do you sail from?')),
      h('p.small.muted', null, L('Kornog s’ouvrira sur la météo de votre port.', 'Kornog will open on the weather at your port.')),
      search,
      h('div.home-question__actions', null, position, h('button.btn.btn--quiet', { type: 'button', onclick: () => this.leave() }, L('Plus tard', 'Later')))
    );
  }

  private show() {
    if (this.el.hidden) this.fill();
    this.el.hidden = false;
    for (const type of ELSEWHERE) document.addEventListener(type, this.onElsewhere, { capture: true, passive: true });
  }

  close(forGood = true): void {
    for (const type of ELSEWHERE) document.removeEventListener(type, this.onElsewhere, { capture: true });
    if (this.el.hidden) return;
    this.el.hidden = true;
    this.el.replaceChildren();
    if (!forGood) return;
    try {
      this.o.storage?.setItem(KEY, 'seen');
    } catch {
      // asked again next time
    }
  }

  private onElsewhere = (e: Event) => {
    if (!this.el.contains(e.target as Node)) this.close();
  };

  private leave() {
    const inside = this.el.contains(document.activeElement);
    this.close();
    if (inside) document.querySelector<HTMLElement>('.search input')?.focus({ preventScroll: true });
  }

  private choosePosition(lat: number, lon: number) {
    // Kept on the device: to about a kilometre, which is all a forecast needs
    const round = (v: number) => Math.round(v * 100) / 100;
    this.choose({ name: this.o.nameNear(lat, lon) ?? L('Mon port', 'My port'), lat: round(lat), lon: round(lon) });
  }

  private choose({ name, lat, lon, region }: HomePlace) {
    const home: HomePlace = { name, lat, lon, ...(region ? { region } : {}) };
    this.close();
    this.o.home.set(home);
    this.ctx.announce(L(`${name} est votre port.`, `${name} is your home port.`));
    this.o.onChosen(home);
  }
}
