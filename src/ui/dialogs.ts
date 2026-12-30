/**
 * Settings and About dialogs (native <dialog>: focus stays inside, Escape closes).
 */
import { L, LANG, setLang, type Lang } from '../i18n';
import type { AppContext } from '../app';
import { CEILINGS } from '../data/point-client';
import type { UnitPrefs } from '../data/units';
import type { HomePort } from '../state/home';
import { DEFAULT_SETTINGS, type MotionPref, type ThemePref } from '../state/settings';
import { advancedFold, differing } from './advanced';
import { h, icon, uid } from './dom';
import { ICONS, brandMarkElement } from './icons';

export function dialogShell(title: string, ...content: (Node | null)[]): HTMLDialogElement {
  const id = uid('dlg');
  const dialog: HTMLDialogElement = h(
    'dialog.dialog',
    { 'aria-labelledby': id },
    h('div.dialog__head', null, h('h2', { id }, title), h('button.btn.btn--icon', { type: 'button', 'aria-label': L('Fermer', 'Close'), onclick: () => dialog.close() }, icon(ICONS.close))),
    h('div.dialog__body', null, content)
  );
  dialog.addEventListener('click', (e) => {
    if (e.target === dialog) dialog.close();
  });
  return dialog;
}

export function radioRow<T extends string>(name: string, label: string, options: [T, string][], get: () => T, set: (v: T) => void): HTMLElement {
  const group = uid(name);
  return h(
    'fieldset.settings__row',
    null,
    h('legend', null, label),
    h(
      'div.segmented',
      null,
      options.map(([value, text]) => {
        const input = h('input.sr-only', { type: 'radio', name: group, value, checked: get() === value, onchange: () => set(value) });
        return h('label.segmented__opt', null, input, h('span', null, text));
      })
    )
  );
}

/** `ask` opens the search of the home port. */
function homeRow({ home, ask }: { home: HomePort; ask: () => void }, close: () => void): HTMLElement {
  const name = h('span');
  const change = h('button.btn', { type: 'button', onclick: () => (close(), ask()) });
  const remove = h('button.btn.btn--quiet', { type: 'button', onclick: () => (home.set(null), change.focus()) }, L('Retirer', 'Remove'));
  const sync = () => {
    const place = home.get();
    name.textContent = place?.name ?? L('Aucun pour l’instant', 'None yet');
    change.textContent = place ? L('Changer', 'Change') : L('Choisir', 'Choose');
    remove.hidden = !place;
  };
  home.subscribe(sync);
  sync();
  return h('div.settings__home', null, name, change, remove);
}

export function createSettingsDialog(ctx: AppContext, homePort?: { home: HomePort; ask: () => void }): HTMLDialogElement {
  const s = () => ctx.settings.get();
  const unit = <K extends keyof UnitPrefs>(key: K) => (v: UnitPrefs[K]) => ctx.settings.update({ units: { ...s().units, [key]: v } });
  const density = h('input', {
    type: 'range',
    min: '0.5',
    max: '2',
    step: '0.25',
    value: String(s().particleDensity),
    oninput: () => ctx.settings.update({ particleDensity: Number(density.value) })
  });
  const usage = h('p.small.muted');
  const refreshUsage = () => {
    const u = ctx.client.budget.usage();
    const [hour, day] = [Math.round(u.hour), Math.round(u.day)];
    usage.textContent = L(
      `Requêtes de prévision détaillée utilisées sur cet appareil : ${hour} sur ${CEILINGS.hour} cette heure, ${day} sur ${CEILINGS.day} aujourd’hui. Les cartes ne comptent pas.`,
      `Detailed forecast requests used on this device: ${hour} of ${CEILINGS.hour} this hour, ${day} of ${CEILINGS.day} today. Maps do not count.`
    );
  };
  type Row = [el: HTMLElement, get: () => string];
  const row = <T extends string>(name: string, label: string, options: [T, string][], get: () => T, set: (v: T) => void): Row => [radioRow(name, label, options, get, set), get];
  const units = [
    row('t', L('Température', 'Temperature'), [['C', '°C'], ['F', '°F']], () => s().units.temperature, unit('temperature')),
    row('p', L('Pression', 'Pressure'), [['hPa', 'hPa'], ['inHg', 'inHg'], ['mmHg', 'mmHg']], () => s().units.pressure, unit('pressure')),
    row('r', L('Précipitations', 'Precipitation'), [['mm', 'mm'], ['in', L('pouces', 'inches')]], () => s().units.precipitation, unit('precipitation')),
    row('l', L('Hauteurs et distances', 'Heights and distances'), [['m', L('mètres, km', 'metres, km')], ['ft', L('pieds, miles', 'feet, miles')]], () => s().units.length, unit('length'))
  ];
  const motion = row<MotionPref>('mo', 'Animations', [['auto', L('Comme le système', 'Same as system')], ['reduce', L('Réduites', 'Reduced')], ['full', L('Complètes', 'Full')]], () => s().motion, (v) => ctx.settings.update({ motion: v }));
  const advanced = advancedFold(
    {
      testid: 'settings-advanced',
      changed: () => differing(s().units, DEFAULT_SETTINGS.units, ['temperature', 'pressure', 'precipitation', 'length']) + differing(s(), DEFAULT_SETTINGS, ['motion', 'particleDensity']),
      reset: () => {
        ctx.settings.update({ units: { ...DEFAULT_SETTINGS.units, speed: s().units.speed }, motion: DEFAULT_SETTINGS.motion, particleDensity: DEFAULT_SETTINGS.particleDensity });
        for (const [el, get] of [...units, motion]) el.querySelector<HTMLInputElement>(`input[value="${get()}"]`)!.checked = true;
        density.value = String(s().particleDensity);
      }
    },
    ...units.map(([el]) => el),
    motion[0],
    h('label.field', null, L('Densité des particules', 'Particle density'), density),
    usage
  );
  const dialog: HTMLDialogElement = dialogShell(
    L('Réglages', 'Settings'),
    homePort ? h('h3', null, L('Mon port', 'My port')) : null,
    homePort ? homeRow(homePort, () => dialog.close()) : null,
    h('h3', null, L('Affichage', 'Display')),
    radioRow('w', L('Vent', 'Wind'), [['kmh', 'km/h'], ['ms', 'm/s'], ['kt', L('nœuds', 'knots')], ['bft', 'Beaufort'], ['mph', 'mph']], () => s().units.speed, unit('speed')),
    radioRow<Lang>('lang', L('Langue', 'Language'), [['fr', 'Français'], ['en', 'English']], () => LANG, (v) => setLang(v)),
    radioRow<ThemePref>('th', L('Thème', 'Theme'), [['auto', L('Comme le système', 'Same as system')], ['light', L('Clair', 'Light')], ['dark', L('Sombre', 'Dark')]], () => s().theme, (v) => ctx.settings.update({ theme: v })),
    advanced.root
  );
  dialog.addEventListener('toggle', () => {
    refreshUsage();
    advanced.sync();
  });
  refreshUsage();
  return dialog;
}
export function createAboutDialog(): HTMLDialogElement {
  const a = (href: string, text: string) => h('a', { href, target: '_blank', rel: 'noopener' }, text);
  return dialogShell(
    L('À propos de Kornog', 'About Kornog'),
    h('div.brand-lockup', { 'aria-hidden': 'true' }, brandMarkElement(), h('span.brand__name', null, 'Kornog')),
    h('p', null, L('Kornog est une carte météo libre et gratuite qui fonctionne entièrement dans votre navigateur : pas de compte, pas de publicité, pas de serveur à nous. Les données viennent directement de sources ouvertes.', 'Kornog is a free, open-source weather map that runs entirely in your browser: no account, no ads, no server of ours. The data comes straight from open sources.')),
    h('p', null, L('Kornog, c’est le vent d’ouest en breton : celui qui amène la météo sur la Bretagne.', 'Kornog is the west wind in Breton: the one that brings Brittany its weather.')),
    h('h3', null, L('Jusqu’où s’y fier', 'How far to trust it')),
    h('p', null, L('Une prévision peut se tromper, surtout au-delà de trois jours et près des côtes. Avant de partir, lisez aussi le bulletin marine officiel.', 'A forecast can be wrong, especially beyond three days and near the coast. Before you leave, also read the official shipping forecast.')),
    h('p', null, L('La vue Carte est une aide, pas une carte marine officielle. Des balises et des profondeurs peuvent manquer ou être mal placées. Les profondeurs viennent d’une grille européenne d’un point tous les 115 m : une roche ou un seuil entre deux points n’apparaît pas, et la carte peut indiquer de l’eau là où ça découvre. Son producteur indique de ne pas l’utiliser pour la navigation. Elles sont comptées depuis la plus basse mer astronomique, marée non comprise. Pour naviguer, gardez à bord les cartes officielles à jour.', 'The Chart view is an aid, not an official nautical chart. Marks and depths may be missing or in the wrong place. The depths come from a European grid with one point every 115 m: a rock or a sill between two points does not appear, and the chart may show water where it dries. The producer of the grid says not to use it for navigation. Depths are measured from lowest astronomical tide, tide not included. To navigate, keep up-to-date official charts on board.')),
    h('h3', null, L('Sources de données', 'Data sources')),
    h(
      'ul.about__list',
      null,
      h('li', null, a('https://open-meteo.com/', 'Open-Meteo'), L(' : cartes et prévisions de ECMWF, NOAA (GFS), Météo-France, DWD, Met Office, ECCC, JMA, KNMI, DMI, MeteoSwiss et d’autres services nationaux, sous licence CC BY 4.0. L’accès gratuit est réservé à un usage non commercial.', ': maps and forecasts from ECMWF, NOAA (GFS), Météo-France, DWD, Met Office, ECCC, JMA, KNMI, DMI, MeteoSwiss and other national services, under the CC BY 4.0 licence. Free access is for non-commercial use only.')),
      h('li', null, a('https://www.rainviewer.com/', 'RainViewer'), L(', DWD, NOAA et EUMETSAT pour le radar ; NASA GIBS et EUMETSAT pour le satellite.', ', DWD, NOAA and EUMETSAT for radar; NASA GIBS and EUMETSAT for satellite.')),
      h('li', null, L('Vent observé : ', 'Observed wind: '), a('https://openwindmap.org', 'OpenWindMap'), L(' (© les contributeurs du réseau de balises OpenWindMap), FFVL (Licence Ouverte 2.0), aéroports (METAR, via aviationweather.gov, domaine public) et MétéoSuisse (données ouvertes), rassemblés par ', ' (© the contributors of the OpenWindMap wind network), FFVL (Licence Ouverte 2.0), airports (METAR, via aviationweather.gov, public domain) and MeteoSwiss (open data), gathered by '), a('https://winds.mobi', 'winds.mobi'), L('. Mesures brutes, non vérifiées.', '. Raw, unchecked measures.')),
      h('li', null, L('Niveau observé : marégraphes ', 'Observed water level: '), a('https://doi.org/10.17183/REFMAR#RONIM', 'REFMAR'), L(' (Shom et partenaires), mesures brutes sous Licence Ouverte 2.0.', ' tide gauges (Shom and partners), raw measures under Licence Ouverte 2.0.')),
      h('li', null, a('https://openfreemap.org/', 'OpenFreeMap'), L(' et les contributeurs ', ' and '), a('https://www.openstreetmap.org/copyright', 'OpenStreetMap'), L(' pour le fond de carte.', ' contributors for the base map.')),
      h('li', null, a('https://www.openseamap.org/', 'OpenSeaMap'), L(' (© OpenSeaMap contributors) pour les balises, phares et marques de navigation.', ' (© OpenSeaMap contributors) for buoys, lights and other navigation marks.')),
      h('li', null, L('Vitesses des modèles de bateaux : médianes calculées par Kornog à partir de certificats publics de l’', 'Speeds of the boat models: medians calculated by Kornog from public certificates of the '), a('https://orc.org/', 'ORC'), L(' (Offshore Racing Congress, années 2019 à 2024). Kornog n’est ni un produit de l’ORC ni approuvé par lui.', ' (Offshore Racing Congress, years 2019 to 2024). Kornog is neither an ORC product nor endorsed by ORC.')),
      h('li', null, L('Dangers et balises le long d’un itinéraire et hors ligne : © contributeurs ', 'Dangers and marks along a route and offline: © '), a('https://www.openstreetmap.org/copyright', 'OpenStreetMap'), L(', extraits par Kornog en décembre 2026, sous licence ', ' contributors, extracted by Kornog in December 2026, under the '), a('https://opendatacommons.org/licenses/odbl/1-0/', 'ODbL'), L('.', ' licence.')),
      h('li', null, a('https://emodnet.ec.europa.eu/en/bathymetry', 'EMODnet Bathymetry Consortium'), L(' (2024), EMODnet Digital Bathymetry, pour les profondeurs, sous licence CC BY 4.0 ; couleurs, lignes et arrondis par Kornog.', ' (2024), EMODnet Digital Bathymetry, for the depths, under the CC BY 4.0 licence; colours, lines and rounding by Kornog.')),
      h('li', null, a('https://openwaters.io/charts/seamap', 'Open Waters: Seamap'), L(' (© OpenStreetMap contributors, ODbL) pour les balises détaillées, à l’essai.', ' (© OpenStreetMap contributors, ODbL) for the detailed marks, on trial.')),
      h('li', null, a('https://openwaters.io/sky/', 'Almanac'), L(' (Open Water Software), pour la lune, calculée sur l’appareil, licence MIT.', ' (Open Water Software), for the moon, computed on the device, MIT licence.')),
      h('li', null, a('https://doi.org/10.17882/109129', 'TICON-4'), L(' (Hart-Davis et al., 2025), constantes harmoniques de marée, sous licence CC BY 4.0, via openwatersio/tide-database.', ' (Hart-Davis and others, 2025), tidal harmonic constants, under the CC BY 4.0 licence, via openwatersio/tide-database.')),
      h('li', null, L('Shom : ', 'Shom: '), a('https://doi.org/10.17183/MAREE_COURANTS_RAM', 'Références altimétriques maritimes'), L(' et ', ' and '), a('https://doi.org/10.17183/ATLASCOURANTS2D_NETCDF', 'Atlas de courants de marée 2D'), L(' (2026), sous Licence Ouverte 2.0. Produits non certifiés pour la navigation.', ' (2026), under Licence Ouverte 2.0. Products not certified for navigation.')),
      h('li', null, L('Zones hors ligne : les copies du fond de carte (OpenFreeMap, contributeurs OpenStreetMap) et des prévisions (Open-Meteo, CC BY 4.0) restent sur votre appareil, sous les mêmes attributions ; vous seul lancez leur téléchargement.', 'Offline areas: the copies of the base map (OpenFreeMap, OpenStreetMap contributors) and of the forecasts (Open-Meteo, CC BY 4.0) stay on your device, under the same attributions; only you start their download.')),
      h('li', null, L('Couleurs : combinaison n° 2 du Dictionary of Color Combinations de Sanzo Wada (via ', 'Colours: combination no. 2 of Sanzo Wada’s Dictionary of Color Combinations (via '), a('https://colors.elwyn.co/', 'colors.elwyn.co'), ').')
    ),
    h('h3', null, L('Ce que Kornog ne propose pas', 'What Kornog does not offer')),
    h('p', null, L('Les webcams, la foudre en direct et le suivi des avions n’ont pas de source ouverte utilisable depuis un navigateur. Les cartes du modèle ICON ne sont pas publiées : ICON reste disponible en prévision détaillée et en comparaison.', 'Webcams, live lightning and aircraft tracking have no open source that a browser can use. Maps of the ICON model are not published: ICON is still available in the detailed forecast and in comparisons.')),
    h('h3', null, L('Votre position', 'Your position')),
    h('p', null, L('Le bouton « Ma position » lit le GPS de votre appareil pour afficher votre bateau, votre vitesse et votre cap sur la carte. Cette position n’est jamais envoyée : ni à Kornog, ni à Open-Meteo, ni à personne. Elle n’est ni enregistrée ni placée dans le lien de partage. Seule exception, si vous en faites votre port : ce point, arrondi à environ 1 km, reste sur cet appareil et sert à demander sa prévision. Pour la prévision à votre position, Kornog n’envoie à Open-Meteo qu’un point arrondi à environ 5 km, comme pour n’importe quel lieu choisi sur la carte.', 'The “My position” button reads your device’s GPS to show your boat, your speed and your course on the map. This position is never sent: not to Kornog, not to Open-Meteo, not to anyone. It is neither saved nor put in the share link. The one exception is making it your home port: that point, rounded to about 1 km, stays on this device and is used to ask for its forecast. For the forecast at your position, Kornog only sends Open-Meteo a point rounded to about 5 km, as for any place chosen on the map.')),
    h('p', null, L('Pour le vent observé, winds.mobi reçoit un point arrondi à environ 10 km, ou la zone que montre la carte ; le service des marégraphes du Shom ne reçoit que le numéro du marégraphe.', 'For the observed wind, winds.mobi receives a point rounded to about 10 km, or the area the map shows; the Shom tide gauge service only receives the number of the gauge.')),
    h('h3', null, L('Raccourcis clavier', 'Keyboard shortcuts')),
    h(
      'dl.about__keys',
      null,
      h('dt', null, L('Espace', 'Space')),
      h('dd', null, L('lancer ou arrêter l’animation', 'start or stop the animation')),
      h('dt', null, '← →'),
      h('dd', null, L('pas précédent ou suivant (sur la frise)', 'previous or next step (on the timeline)')),
      h('dt', null, L('Page précédente, Page suivante', 'Page Up, Page Down')),
      h('dd', null, L('un jour plus tôt ou plus tard (sur la frise)', 'one day earlier or later (on the timeline)')),
      h('dt', null, '/'),
      h('dd', null, L('rechercher un lieu', 'search for a place')),
      h('dt', null, 'C'),
      h('dd', null, L('ouvrir ou fermer la vue cockpit ; en navigation, agrandir ou réduire les chiffres', 'open or close the cockpit view; under way, enlarge or collapse the figures')),
      h('dt', null, L('Échap', 'Esc')),
      h('dd', null, L('fermer le panneau ou l’outil ouvert', 'close the open panel or tool'))
    ),
    h('h3', null, 'Licence'),
    h('p', null, L('Code source sous licence GPL-2.0. Police Atkinson Hyperlegible Next (SIL Open Font License).', 'Source code under the GPL-2.0 licence. Typeface: Atkinson Hyperlegible Next (SIL Open Font License).'))
  );
}
