/** Stroke icons drawn for Kornog (24×24, stroke currentColor). */
const s = (d: string) => d;
export const ICONS = {
  wind: s('<path d="M3 8h10a3 3 0 1 0-3-3"/><path d="M3 12h15a3 3 0 1 1-3 3"/><path d="M3 16h7"/>'),
  temperature: s('<path d="M14 14.8V5a2 2 0 1 0-4 0v9.8a4 4 0 1 0 4 0z"/><path d="M12 9v7"/>'),
  precipitation: s('<path d="M7 16a4 4 0 0 1-.5-8A6 6 0 0 1 18 7.5 4 4 0 0 1 17.5 16"/><path d="M9 19l-1 2M13 19l-1 2M17 19l-1 2"/>'),
  clouds: s('<path d="M7 18a5 5 0 0 1-.6-10A7 7 0 0 1 20 10a4 4 0 0 1-1 8z"/>'),
  storms: s('<path d="M7 15a4 4 0 0 1-.5-8A6 6 0 0 1 18 6.5 4 4 0 0 1 17.5 15"/><path d="M13 13l-3 4h4l-3 4"/>'),
  pressure: s('<circle cx="12" cy="12" r="8"/><path d="M12 12l4-3"/><path d="M8 16h8"/>'),
  sea: s('<path d="M2 15c2.5 0 2.5-2 5-2s2.5 2 5 2 2.5-2 5-2 2.5 2 5 2"/><path d="M2 19c2.5 0 2.5-2 5-2s2.5 2 5 2 2.5-2 5-2 2.5 2 5 2"/><path d="M6 10c1-3 4-5 7-4-2 1-2 3 0 4"/>'),
  air: s('<path d="M4 7h9a2 2 0 1 0-2-2"/><circle cx="7" cy="14" r="1.2"/><circle cx="12" cy="16" r="1.2"/><circle cx="17" cy="13" r="1.2"/><circle cx="10" cy="20" r="1"/><circle cx="16" cy="19" r="1"/>'),
  probability: s('<path d="M4 20h16"/><path d="M6 20v-5M10 20V9M14 20v-7M18 20V5"/>'),
  radar: s('<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><path d="M12 12l6-6"/>'),
  satellite: s('<path d="M5 13l6 6M3 15l6 6"/><rect x="9" y="5" width="6" height="6" rx="1" transform="rotate(45 12 8)"/><path d="M16 4l4 4M15 9l3-3"/>'),
  search: s('<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4-4"/>'),
  star: s('<path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8L3.5 9.7l5.9-.9z"/>'),
  play: s('<path d="M8 5l11 7-11 7z" fill="currentColor"/>'),
  pause: s('<path d="M8 5v14M16 5v14" stroke-width="3"/>'),
  chevron: s('<path d="M7 10l5 5 5-5"/>'),
  swap: s('<path d="M8 20V5M4.5 8.5L8 5l3.5 3.5"/><path d="M16 4v15M12.5 15.5L16 19l3.5-3.5"/>'),
  pencil: s('<path d="M4 20l1-4.5L15.5 5l3.5 3.5L8.5 19z"/><path d="M13.5 7l3.5 3.5"/>'),
  port: s('<circle cx="12" cy="5" r="2"/><path d="M12 7v13M8 11h8M4.5 14c.5 4 3.5 6 7.5 6s7-2 7.5-6"/>'),
  prev: s('<path d="M15 6l-6 6 6 6"/>'),
  next: s('<path d="M9 6l6 6-6 6"/>'),
  close: s('<path d="M6 6l12 12M18 6L6 18"/>'),
  layers: s('<path d="M12 3l9 5-9 5-9-5z"/><path d="M3 13l9 5 9-5"/>'),
  tools: s('<path d="M14.7 6.3a4 4 0 0 1-5.4 5.4L4 17l3 3 5.3-5.3a4 4 0 0 1 5.4-5.4l-2.6 2.6-2.4-.6-.6-2.4z"/>'),
  settings: s('<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1"/>'),
  help: s('<circle cx="12" cy="12" r="9"/><path d="M9.3 9.2a2.8 2.8 0 1 1 4 2.6c-.9.5-1.3 1-1.3 2M12 16.6v.5"/>'),
  info: s('<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5v.5"/>'),
  globe: s('<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3.5 3 14.5 0 18M12 3c-3 3.5-3 14.5 0 18"/>'),
  map: s('<path d="M3 6l6-2 6 2 6-2v14l-6 2-6-2-6 2z"/><path d="M9 4v14M15 6v14"/>'),
  route: s('<circle cx="6" cy="18" r="2"/><circle cx="18" cy="6" r="2"/><path d="M8 18h6a3 3 0 0 0 0-6h-4a3 3 0 0 1 0-6h6"/>'),
  ruler: s('<path d="M3 17L17 3l4 4L7 21z"/><path d="M7 13l2 2M10 10l2 2M13 7l2 2"/>'),
  split: s('<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M12 4v16"/>'),
  share: s('<circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="6" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="M8.2 10.8l7.6-3.6M8.2 13.2l7.6 3.6"/>'),
  locate: s('<circle cx="12" cy="12" r="3.5"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4"/>'),
  isolines: s('<path d="M3 8c4-3 8 3 12 0s4-2 6-1"/><path d="M3 13c4-3 8 3 12 0s4-2 6-1"/><path d="M3 18c4-3 8 3 12 0s4-2 6-1"/>'),
  particles: s('<path d="M4 8h4M10 8h2M4 12h7M14 12h6M6 16h3M12 16h5"/>'),
  offline: s('<path d="M7 17a4 4 0 0 1-.5-8A6 6 0 0 1 18 8.5a4 4 0 0 1-.5 8.5"/><path d="M12 11v9M8.5 16.5L12 20l3.5-3.5"/>'),
  download: s('<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>'),
  upload: s('<path d="M12 20V9M7 14l5-5 5 5M5 4h14"/>'),
  trash: s('<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>'),
  plus: s('<path d="M12 5v14M5 12h14"/>'),
  check: s('<path d="M5 12l5 5 9-10"/>'),
  alert: s('<path d="M12 3l10 18H2z"/><path d="M12 10v5M12 18v.5"/>'),
  refresh: s('<path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/>'),
  menu: s('<path d="M4 7h16M4 12h16M4 17h16"/>'),
  navigate: s('<path d="M12 3l7 17-7-4-7 4z"/>'),
  gauge: s('<path d="M4 17a8 8 0 1 1 16 0"/><path d="M12 17l4-6"/><path d="M7 17h.01M12 9v.01M17 17h.01"/>'),
  moon: s('<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/>'),
  home: s('<path d="M4 11l8-7 8 7"/><path d="M6 9.5V20h12V9.5"/><path d="M10 20v-5h4v5"/>'),
  anchor: s('<circle cx="12" cy="5" r="2"/><path d="M12 7v13M8 11h8M4 14c.5 3.5 3.6 6 8 6s7.5-2.5 8-6"/>'),
  more: s('<path d="M5 12h.01M12 12h.01M19 12h.01" stroke-width="3"/>'),
  minus: s('<path d="M5 12h14"/>'),
  sparkle: s('<path d="M12 3l2 6 6 2-6 2-2 6-2-6-6-2 6-2z"/>')
} as const;
export type IconName = keyof typeof ICONS;

/** The Kornog mark: a K whose arms are three isobars that also read as a swell (the top one in the accent).
 * Colours come from the --brand-* tokens; public/favicon.svg carries the same drawing with literal colours. */
export const BRAND_MARK =
  '<svg class="brand__svg" viewBox="0 0 512 512" aria-hidden="true" focusable="false"><rect class="brand__badge" width="512" height="512" rx="112"/><g transform="translate(18 0)"><path class="brand__stem" d="M150 112V400"/><path class="brand__iso brand__iso--gust" d="M170 244C250 244 290 108 396 108"/><path class="brand__iso" d="M170 264C250 232 310 296 396 264"/><path class="brand__iso" d="M170 284C250 284 290 420 396 420"/></g></svg>';

/** The mark as a ready element (header brand and About dialog). */
export function brandMarkElement(): HTMLElement {
  const mark = document.createElement('span');
  mark.className = 'brand__mark';
  mark.setAttribute('aria-hidden', 'true');
  mark.innerHTML = BRAND_MARK;
  return mark;
}
