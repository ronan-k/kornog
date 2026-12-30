/**
 * Place search: an ARIA 1.2 combobox over the Open-Meteo geocoding API (French names), which
 * also accepts typed coordinates, plus a « Ma position » button.
 */
import { asksForMark, marksNamed, wantsMarks } from '../data/mark-search';
import { L } from '../i18n';
import { LANG } from '../i18n';
import type { AppContext } from '../app';
import { API, buildUrl } from '../data/point-client';
import { HARBOURS } from '../data/harbours';
import { NARROWS } from '../data/stream-atlas';
import { TIDE_PORTS } from '../data/tide-ports';
import { flyTo } from '../map/map';
import { h, icon, uid } from '../ui/dom';
import { ICONS } from '../ui/icons';
import { formatLatLon, haversine, type LatLon } from './geo';
import { LOCATION_HELP } from './location-help';

interface GeoResult {
  id?: number;
  name: string;
  latitude: number;
  longitude: number;
  elevation?: number;
  country?: string;
  admin1?: string;
  population?: number;
}

interface Option {
  /** Map zoom on picking it; 9 by default. */
  zoom?: number;
  name: string;
  /** Region and country, shown under the name so that namesakes are told apart. */
  region?: string;
  lat: number;
  lon: number;
  detail: string;
}

/** Close enough to see the mark among its neighbours. */
const MARK_ZOOM = 13;
const DEBOUNCE_MS = 250;
const NUM = String.raw`(-?\d{1,3}(?:[.,]\d+)?)`;
const COORDS = new RegExp(String.raw`^\s*${NUM}\s*[,;\s]\s*${NUM}\s*$`);

/** « 47°34,12 », « 47 34 12 » or « 47.57 » in degrees; null when a part is out of its range. */
function angle(text: string): number | null {
  if (!/^-?\d[\d.,°º'′’"″”\s]*$/.test(text)) return null;
  const parts = (text.match(/\d+(?:[.,]\d+)?/g) ?? []).map((n) => n.replace(',', '.'));
  // Only the last one may have decimals
  if (parts.length > 3 || parts.slice(0, -1).some((n) => n.includes('.'))) return null;
  const [d, m = 0, s = 0] = parts.map(Number);
  return m >= 60 || s >= 60 ? null : (text.startsWith('-') ? -1 : 1) * (d + m / 60 + s / 3600);
}

/** The two halves of a position in degrees and minutes, told apart by their letters or else by their degree signs. */
function halves(text: string): [string, string] | null {
  const m = /^[NSEWO]/i.test(text) ? /^([NSEWO][^NSEWO]+)([NSEWO][^NSEWO]+)$/i.exec(text) : (/^([^NSEWO]+[NSEWO])([^NSEWO]+[NSEWO])$/i.exec(text) ?? /^([^NSEWO]+?[\s,;])\s*(-?\d{1,3}\s*[°º][^°º]*)$/i.exec(text));
  return m && [m[1], m[2]].map((h) => h.replace(/^[\s,;]+|[\s,;]+$/g, '')) as [string, string] | null;
}

/**
 * « 45.76, 4.84 », « 45,76 4,84 » or « 45,76; 4,84 » as latitude then longitude, or a position as on a
 * chart: « 47°34,12′ N, 2°52,5′ O », « 47 34.12 N 2 52.5 W ». Null when it is neither.
 */
export function parseCoordinates(text: string): { lat: number; lon: number } | null {
  const m = COORDS.exec(text);
  let lat: number | null = null;
  let lon: number | null = null;
  if (m) [lat, lon] = [m[1], m[2]].map((n) => Number(n.replace(',', '.')));
  else {
    const two = halves(text.trim());
    if (!two) return null;
    const letters = two.map((h) => /[NSEWO]/i.exec(h)?.[0].toUpperCase() ?? '');
    const values = two.map((h, i) => {
      const v = angle(h.replace(/[NSEWO]/i, '').trim());
      if (v === null || !letters[i]) return v;
      // A letter says the side: a minus sign as well would say it twice
      return v < 0 ? null : 'SWO'.includes(letters[i]) ? -v : v;
    });
    const north = letters.map((l) => 'NS'.includes(l));
    if (letters[0] && north[0] === north[1]) return null;
    [lat, lon] = letters[0] && north[1] ? [values[1], values[0]] : values;
  }
  if (lat === null || lon === null || !Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  return { lat, lon };
}

/** Known water: the tide ports and the narrows the app already carries. */
const KNOWN_KM = 30;
const byKnownWater = (p: LatLon) => [...TIDE_PORTS, ...NARROWS].some((w) => haversine(p, w) < KNOWN_KM);
const SEA_NAME = /-(?:sur|en|lès)-mer\b|plage|^port\b/i;

/**
 * How likely a place is by the sea, from 0 to 2.6, from what the answer and the app already hold: its
 * height (nil above 75 m), its name, and a tide port or a narrows close by, which only counts low down.
 * An unknown height counts half-way; -9999 is how the service writes a point in the water.
 */
function seaside(r: { name?: string; latitude: number; longitude: number; elevation?: number }): number {
  const e = r.elevation;
  const low = e === undefined ? 0.5 : Math.min(1, Math.max(0, (75 - e) / 60));
  const coast = SEA_NAME.test(r.name ?? '') ? Math.max(low, 0.9) : low;
  return 2 * coast + (coast > 0.1 && byKnownWater({ lat: r.latitude, lon: r.longitude }) ? 0.6 : 0);
}

/**
 * Geocoding results by size, nearness and the sea together: a port of 76,000 people comes before a
 * hamlet of the same name that happens to be closer to the middle of the map, Camaret-sur-Mer before
 * Camaret-sur-Aigues, while an inland place stays first when the map is on it. Ties keep the API's order.
 */
export function rankGeocoding<T extends { name?: string; latitude: number; longitude: number; population?: number; elevation?: number }>(results: readonly T[], centre: LatLon): T[] {
  const score = (r: T) => Math.log10((r.population ?? 0) + 10) - 2.5 * Math.log10(haversine(centre, { lat: r.latitude, lon: r.longitude }) + 20) + seaside(r);
  return results
    .map((r, i) => ({ r, i, s: score(r) }))
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .map((x) => x.r);
}

/** Other spellings to try when a name finds nothing: « st » in full, a missing apostrophe, the port a bay is named after, then the end cut by 1 and 2 letters. */
export function fallbackQueries(text: string): string[] {
  const t = text.trim();
  const full = t.replace(/(^|[\s-])st(?=[\s-])/gi, '$1saint').replace(/(^|[\s-])ste(?=[\s-])/gi, '$1sainte').replace(/(^|\s)([dl])\s(?=[aeiouyhàâéèêëîïôœùû])/gi, "$1$2'");
  const named = full.replace(/^(?:baie|rade|golfe|anse|pertuis|port|pointe|cap|île|ile|phare)\s+(?:de\s+la\s+|de\s+l['’]|des\s+|du\s+|de\s+|d['’])/i, '');
  const cut = [1, 2].map((n) => full.slice(0, -n).trim()).filter((q) => q.length >= 4);
  return [...new Set([full, named, ...cut])].filter((q) => q !== t);
}

const plain = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[’'-]/g, ' ').toLowerCase().replace(/\s+/g, ' ').trim();
/** Words that begin several passages, and towns that are places of their own. */
const COMMON = /^(?:de|chenal|passage|abords|entree|pertuis|passes|goulet|saint|malo|saint malo|brest|arcachon|golfe|du golfe|ile|barfleur|morbihan|du morbihan)$/;

/** Narrows known to sailors that the place names service does not have: « Raz de Sein ». */
export function passagesNamed(text: string): Option[] {
  const q = plain(text);
  if (q.length < 3 || COMMON.test(q)) return [];
  return NARROWS.filter((n) => ` ${plain(n.name)}`.includes(` ${q}`)).map((n) => ({ name: n.name, lat: n.lat, lon: n.lon, detail: L('Passage à fort courant', 'Passage with a strong stream') }));
}

/** A town of the service and its harbour are the same place this close. */
const SAME_TOWN_KM = 3;
const inFull = (text: string) => plain(text).replace(/^st /, 'saint ');

/** The answer of the service, with the harbours of that name it had no room for; nothing of it is taken away. */
export function withHarbours<T extends { name: string; latitude: number; longitude: number }>(text: string, found: readonly T[]): (T | (typeof HARBOURS)[number])[] {
  const q = inFull(text);
  // « Saint » alone, or two letters, name no harbour
  if (q.length < 4 || /^sainte?$/.test(q)) return [...found];
  const missing = HARBOURS.filter((p) => plain(p.name).startsWith(q) && !found.some((r) => plain(r.name) === plain(p.name) || haversine({ lat: r.latitude, lon: r.longitude }, { lat: p.latitude, lon: p.longitude }) < SAME_TOWN_KM));
  return [...found, ...missing];
}

export interface SearchOptions {
  /** What a choice does, instead of opening the forecast of the place. */
  onPick?: (place: { name: string; lat: number; lon: number; region?: string }) => void;
  label?: string;
  placeholder?: string;
  /** False: without its « Ma position » button. */
  locate?: boolean;
}

/** One position from the device; `button` shows the wait, and a refusal is explained in a notice. */
export function locateUser(ctx: AppContext, button: HTMLElement, onFix: (lat: number, lon: number) => void): void {
  if (!('geolocation' in navigator)) {
    ctx.notices.show({ id: 'geolocation', kind: 'warning', text: L('Votre navigateur ne permet pas de vous localiser. Recherchez un lieu à la place.', 'Your browser cannot locate you. Search for a place instead.') });
    return;
  }
  button.setAttribute('aria-busy', 'true');
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      button.removeAttribute('aria-busy');
      onFix(pos.coords.latitude, pos.coords.longitude);
    },
    (err) => {
      button.removeAttribute('aria-busy');
      const text =
        err.code === err.PERMISSION_DENIED
          ? L(`Localisation refusée. ${LOCATION_HELP}`, `Location refused. ${LOCATION_HELP}`)
          : err.code === err.TIMEOUT
            ? L('La localisation a pris trop de temps. Réessayez ou recherchez un lieu.', 'Finding your location took too long. Try again or search for a place.')
            : L('Votre position n’a pas pu être déterminée. Recherchez un lieu à la place.', 'Your position could not be found. Search for a place instead.');
      ctx.notices.show({ id: 'geolocation', kind: 'warning', text });
    },
    { enableHighAccuracy: false, timeout: 15_000, maximumAge: 300_000 }
  );
}

export function createSearch(ctx: AppContext, options: SearchOptions = {}): HTMLElement {
  const listId = uid('search-list');
  const statusId = uid('search-status');
  const input = h('input.input.search__input', {
    type: 'search',
    role: 'combobox',
    placeholder: options.placeholder ?? L('Rechercher un lieu', 'Search for a place'),
    'aria-label': options.label ?? L('Rechercher un lieu', 'Search for a place'),
    'aria-autocomplete': 'list',
    'aria-expanded': 'false',
    'aria-controls': listId,
    'aria-describedby': statusId,
    autocomplete: 'off',
    spellcheck: 'false',
    enterkeyhint: 'search'
  });
  const listbox = h('ul.search__list.surface', { id: listId, role: 'listbox', 'aria-label': L('Lieux trouvés', 'Places found'), hidden: true });
  const status = h('div.sr-only', { id: statusId, role: 'status' });
  const locate = h('button.btn.btn--icon.search__locate', { type: 'button', 'aria-label': L('Météo à ma position', 'Weather at my position'), title: L('Météo à ma position', 'Weather at my position') }, icon(ICONS.locate));

  let places: Option[] = [];
  let active = -1;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let abort: AbortController | null = null;
  let seq = 0;

  const close = () => {
    listbox.hidden = true;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
    active = -1;
  };

  const setActive = (i: number) => {
    active = i;
    [...listbox.children].forEach((li, k) => li.setAttribute('aria-selected', String(k === i)));
    const li = listbox.children[i] as HTMLElement | undefined;
    if (li) {
      input.setAttribute('aria-activedescendant', li.id);
      li.scrollIntoView?.({ block: 'nearest' });
    } else input.removeAttribute('aria-activedescendant');
  };

  const render = (message?: string) => {
    listbox.replaceChildren();
    active = -1;
    input.removeAttribute('aria-activedescendant');
    if (message) {
      listbox.append(h('li.search__message.muted.small', { role: 'presentation' }, message));
    }
    places.forEach((o, i) => {
      listbox.append(
        h(
          'li.search__option',
          {
            id: `${listId}-${i}`,
            role: 'option',
            'aria-selected': 'false',
            // mousedown keeps focus in the input; the pick happens on click
            onmousedown: (e: Event) => e.preventDefault(),
            onclick: () => pick(o)
          },
          h('span.search__name', null, o.name),
          o.detail ? h('span.search__detail.muted.small', null, o.detail) : null
        )
      );
    });
    const open = places.length > 0 || !!message;
    listbox.hidden = !open;
    input.setAttribute('aria-expanded', String(open));
    status.textContent = message ?? (places.length === 1 ? L('1 lieu trouvé.', '1 place found.') : L(`${places.length} lieux trouvés.`, `${places.length} places found.`));
  };

  const pick = (o: Option) => {
    // A scheduled or in-flight query must not reopen the list after the choice
    clearTimeout(timer);
    abort?.abort();
    abort = null;
    seq++;
    input.value = o.name;
    close();
    if (options.onPick) return options.onPick(o);
    flyTo(ctx, o.lon, o.lat, o.zoom ?? 9);
    ctx.store.update({ point: { lat: o.lat, lon: o.lon, tab: 'forecast', name: o.name, region: o.region } });
    ctx.announce(L(`${o.name} : prévisions ouvertes.`, `${o.name}: forecast open.`));
    // Keyboard users land on the forecast: the panel renders after the store update
    setTimeout(() => document.querySelector<HTMLElement>('.point-panel__title')?.focus(), 0);
  };

  const query = async (text: string) => {
    const mySeq = ++seq;
    abort?.abort();
    abort = null;
    const coords = parseCoordinates(text);
    const coordOption: Option[] = coords ? [{ name: formatLatLon(coords.lat, coords.lon), lat: coords.lat, lon: coords.lon, detail: L('Coordonnées', 'Coordinates') }] : [];
    if (coords || text.trim().length < 2) {
      places = coordOption;
      if (places.length) render();
      else close();
      return;
    }
    const passages = passagesNamed(text);
    // Without a map, rank as if it showed France
    const centre = () => ctx.map?.getCenter() ?? { lat: 46.6, lng: 2.5 };
    const markOptions = async (): Promise<Option[]> => {
      const c = centre();
      return (await marksNamed(text, { lat: c.lat, lon: c.lng })).map((m) => ({ name: m.name, lat: m.lat, lon: m.lon, detail: m.detail, zoom: MARK_ZOOM }));
    };
    const ctrl = new AbortController();
    abort = ctrl;
    try {
      let found: GeoResult[] = [];
      let other: string | undefined;
      for (const name of [text.trim(), ...fallbackQueries(text)]) {
        const url = buildUrl(API.geocoding, { name, count: 10, language: LANG, format: 'json' });
        const res = await ctx.client.get<{ results?: GeoResult[] }>(url, { cost: 0, signal: ctrl.signal, ttlMs: 7 * 86_400_000 });
        if (mySeq !== seq) return;
        found = res.data.results ?? [];
        if (found.length) {
          if (name !== text.trim()) other = name;
          break;
        }
      }
      const c = centre();
      const listed = withHarbours(text, found);
      places = passages.concat(rankGeocoding<GeoResult>(listed, { lat: c.lat, lon: c.lng }).map((r) => ({
        name: r.name,
        lat: r.latitude,
        lon: r.longitude,
        region: [r.admin1 && r.admin1 !== r.name ? r.admin1 : '', r.country ?? ''].filter(Boolean).join(', ') || undefined,
        detail: [r.admin1 && r.admin1 !== r.name ? r.admin1 : '', r.country ?? ''].filter(Boolean).join(', ')
      })));
      if (wantsMarks(text, listed)) {
        const marks = await markOptions();
        if (mySeq !== seq) return;
        places = asksForMark(text) ? [...passages, ...marks, ...places.slice(passages.length)] : places.concat(marks);
        // A mark bears the name typed: no « nothing for » above it
        if (marks.length) other = undefined;
      }
      render(!places.length ? L('Aucun lieu trouvé.', 'No place found.') : other && !passages.length ? L(`Rien pour « ${text.trim()} ». Lieux proches :`, `Nothing for “${text.trim()}”. Similar places:`) : undefined);
    } catch (e) {
      if (mySeq !== seq || (e as { name?: string })?.name === 'AbortError') return;
      // The marks are on the device: without a network the one asked for is still found
      const marks = asksForMark(text) ? await markOptions() : [];
      if (mySeq !== seq) return;
      places = passages.concat(marks);
      if (marks.length) return render();
      render(L('La recherche n’a pas abouti. Vérifiez la connexion puis réessayez.', 'The search failed. Check the connection, then try again.'));
    }
  };

  input.addEventListener('input', () => {
    clearTimeout(timer);
    const text = input.value;
    timer = setTimeout(() => void query(text), DEBOUNCE_MS);
  });

  input.addEventListener('keydown', (e) => {
    const n = places.length;
    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault();
        if (listbox.hidden && n) render();
        if (n) setActive(active < n - 1 ? active + 1 : 0);
        break;
      case 'ArrowUp':
        e.preventDefault();
        if (listbox.hidden && n) render();
        if (n) setActive(active > 0 ? active - 1 : n - 1);
        break;
      case 'Enter': {
        if (active >= 0 && places[active]) {
          e.preventDefault();
          pick(places[active]);
        } else {
          // Enter without a highlighted option: search now, or take typed coordinates
          e.preventDefault();
          clearTimeout(timer);
          const coords = parseCoordinates(input.value);
          if (coords) pick({ name: formatLatLon(coords.lat, coords.lon), lat: coords.lat, lon: coords.lon, detail: '' });
          else if (n) pick(places[0]);
          else void query(input.value);
        }
        break;
      }
      case 'Escape':
        if (!listbox.hidden) {
          e.preventDefault();
          e.stopPropagation();
          close();
        } else if (input.value) {
          e.preventDefault();
          e.stopPropagation();
          input.value = '';
          places = [];
        }
        break;
      default:
        break;
    }
  });

  input.addEventListener('blur', () => {
    // Let a click on an option land first
    setTimeout(close, 150);
  });

  locate.addEventListener('click', () =>
    locateUser(ctx, locate, (lat, lon) => {
      pick({ name: L('Ma position', 'My position'), lat, lon, detail: '' });
      input.value = '';
    })
  );

  return h('div.search', { role: 'search' }, h('span.search__icon', { 'aria-hidden': 'true' }, icon(ICONS.search)), input, options.locate === false ? null : locate, listbox, status);
}
