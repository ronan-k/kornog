/**
 * Settings and About dialogs (native <dialog>: focus stays inside, Escape closes).
 */
import type { AppContext } from '../app';
import { CEILINGS } from '../data/point-client';
import type { UnitPrefs } from '../data/units';
import type { MotionPref, ThemePref } from '../state/settings';
import { h, icon, uid } from './dom';
import { ICONS, brandMarkElement } from './icons';

export function dialogShell(title: string, ...content: (Node | null)[]): HTMLDialogElement {
  const id = uid('dlg');
  const dialog: HTMLDialogElement = h(
    'dialog.dialog',
    { 'aria-labelledby': id },
    h('div.dialog__head', null, h('h2', { id }, title), h('button.btn.btn--icon', { type: 'button', 'aria-label': 'Fermer', onclick: () => dialog.close() }, icon(ICONS.close))),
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

export function createSettingsDialog(ctx: AppContext): HTMLDialogElement {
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
    usage.textContent = `Requêtes de prévision détaillée utilisées sur cet appareil : ${Math.round(u.hour)} sur ${CEILINGS.hour} cette heure, ${Math.round(u.day)} sur ${CEILINGS.day} aujourd’hui. Les cartes ne comptent pas.`;
  };
  const dialog = dialogShell(
    'Réglages',
    h('h3', null, 'Unités'),
    radioRow('t', 'Température', [['C', '°C'], ['F', '°F']], () => s().units.temperature, unit('temperature')),
    radioRow('w', 'Vent', [['kmh', 'km/h'], ['ms', 'm/s'], ['kt', 'nœuds'], ['bft', 'Beaufort'], ['mph', 'mph']], () => s().units.speed, unit('speed')),
    radioRow('p', 'Pression', [['hPa', 'hPa'], ['inHg', 'inHg'], ['mmHg', 'mmHg']], () => s().units.pressure, unit('pressure')),
    radioRow('r', 'Précipitations', [['mm', 'mm'], ['in', 'pouces']], () => s().units.precipitation, unit('precipitation')),
    radioRow('l', 'Hauteurs et distances', [['m', 'mètres, km'], ['ft', 'pieds, miles']], () => s().units.length, unit('length')),
    h('h3', null, 'Affichage'),
    radioRow<ThemePref>('th', 'Thème', [['auto', 'Comme le système'], ['light', 'Clair'], ['dark', 'Sombre']], () => s().theme, (v) => ctx.settings.update({ theme: v })),
    radioRow<MotionPref>('mo', 'Animations', [['auto', 'Comme le système'], ['reduce', 'Réduites'], ['full', 'Complètes']], () => s().motion, (v) => ctx.settings.update({ motion: v })),
    h('label.field', null, 'Densité des particules', density),
    h('h3', null, 'Données'),
    usage
  );
  dialog.addEventListener('toggle', refreshUsage);
  refreshUsage();
  return dialog;
}

export function createAboutDialog(): HTMLDialogElement {
  const a = (href: string, text: string) => h('a', { href, target: '_blank', rel: 'noopener' }, text);
  return dialogShell(
    'À propos de Kornog',
    h('div.brand-lockup', { 'aria-hidden': 'true' }, brandMarkElement(), h('span.brand__name', null, 'Kornog')),
    h('p', null, 'Kornog est une carte météo libre et gratuite qui fonctionne entièrement dans votre navigateur : pas de compte, pas de publicité, pas de serveur à nous. Les données viennent directement de sources ouvertes.'),
    h('p', null, 'Kornog, c’est le vent d’ouest en breton : celui qui amène la météo sur la Bretagne.'),
    h('h3', null, 'Jusqu’où s’y fier'),
    h('p', null, 'Une prévision peut se tromper, surtout au-delà de trois jours et près des côtes. Avant de partir, lisez aussi le bulletin marine officiel.'),
    h('p', null, 'La vue Carte est une aide, pas une carte marine officielle. Des balises et des profondeurs peuvent manquer ou être mal placées. Les profondeurs viennent d’une grille européenne d’un point tous les 115 m : une roche ou un seuil entre deux points n’apparaît pas, et la carte peut indiquer de l’eau là où ça découvre. Son producteur indique de ne pas l’utiliser pour la navigation. Elles sont comptées depuis la plus basse mer astronomique, marée non comprise. Pour naviguer, gardez à bord les cartes officielles à jour.'),
    h('h3', null, 'Sources de données'),
    h(
      'ul.about__list',
      null,
      h('li', null, a('https://open-meteo.com/', 'Open-Meteo'), ' : cartes et prévisions de ECMWF, NOAA (GFS), Météo-France, DWD, Met Office, ECCC, JMA, KNMI, DMI, MeteoSwiss et d’autres services nationaux, sous licence CC BY 4.0. L’accès gratuit est réservé à un usage non commercial.'),
      h('li', null, a('https://www.rainviewer.com/', 'RainViewer'), ', DWD, NOAA et EUMETSAT pour le radar ; NASA GIBS et EUMETSAT pour le satellite.'),
      h('li', null, a('https://openfreemap.org/', 'OpenFreeMap'), ' et les contributeurs ', a('https://www.openstreetmap.org/copyright', 'OpenStreetMap'), ' pour le fond de carte.'),
      h('li', null, a('https://www.openseamap.org/', 'OpenSeaMap'), ' (© OpenSeaMap contributors) pour les balises, phares et marques de navigation.'),
      h('li', null, a('https://emodnet.ec.europa.eu/en/bathymetry', 'EMODnet Bathymetry Consortium'), ' (2024), EMODnet Digital Bathymetry, pour les profondeurs, sous licence CC BY 4.0 ; couleurs, lignes et arrondis par Kornog.'),
      h('li', null, a('https://doi.org/10.17882/109129', 'TICON-4'), ' (Hart-Davis et al., 2025), constantes harmoniques de marée, sous licence CC BY 4.0, via openwatersio/tide-database.'),
      h('li', null, 'Shom : ', a('https://doi.org/10.17183/MAREE_COURANTS_RAM', 'Références altimétriques maritimes'), ' et ', a('https://doi.org/10.17183/ATLASCOURANTS2D_NETCDF', 'Atlas de courants de marée 2D'), ' (2026), sous Licence Ouverte 2.0. Produits non certifiés pour la navigation.'),
      h('li', null, 'Zones hors ligne : les copies du fond de carte (OpenFreeMap, contributeurs OpenStreetMap) et des prévisions (Open-Meteo, CC BY 4.0) restent sur votre appareil, sous les mêmes attributions ; vous seul lancez leur téléchargement.'),
      h('li', null, 'Couleurs : combinaison n° 2 du Dictionary of Color Combinations de Sanzo Wada (via ', a('https://colors.elwyn.co/', 'colors.elwyn.co'), ').')
    ),
    h('h3', null, 'Ce que Kornog ne propose pas'),
    h('p', null, 'Les webcams, la foudre en direct et le suivi des avions n’ont pas de source ouverte utilisable depuis un navigateur. Les cartes du modèle ICON ne sont pas publiées : ICON reste disponible en prévision détaillée et en comparaison.'),
    h('h3', null, 'Votre position'),
    h('p', null, 'Le bouton « Ma position » lit le GPS de votre appareil pour afficher votre bateau, votre vitesse et votre cap sur la carte. Cette position n’est jamais envoyée : ni à Kornog, ni à Open-Meteo, ni à personne. Elle n’est ni enregistrée ni placée dans le lien de partage. Pour la prévision à votre position, Kornog n’envoie à Open-Meteo qu’un point arrondi à environ 5 km, comme pour n’importe quel lieu choisi sur la carte.'),
    h('h3', null, 'Raccourcis clavier'),
    h(
      'dl.about__keys',
      null,
      h('dt', null, 'Espace'),
      h('dd', null, 'lancer ou arrêter l’animation'),
      h('dt', null, '← →'),
      h('dd', null, 'pas précédent ou suivant (sur la frise)'),
      h('dt', null, 'Page précédente, Page suivante'),
      h('dd', null, 'un jour plus tôt ou plus tard (sur la frise)'),
      h('dt', null, '/'),
      h('dd', null, 'rechercher un lieu'),
      h('dt', null, 'C'),
      h('dd', null, 'ouvrir ou fermer la vue cockpit'),
      h('dt', null, 'Échap'),
      h('dd', null, 'fermer le panneau ou l’outil ouvert')
    ),
    h('h3', null, 'Licence'),
    h('p', null, 'Code source sous licence GPL-2.0. Police Atkinson Hyperlegible Next (SIL Open Font License).')
  );
}
