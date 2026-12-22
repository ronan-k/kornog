/**
 * « Aide »: what Kornog must not be used for, then the gestures, the units, the layers and how far
 * to trust a forecast. Sections fold so the page stays short on a phone.
 */
import { officialLink } from '../panels/official';
import { beaufortName } from './cockpit-data';
import { dialogShell } from './dialogs';
import { h } from './dom';

/** First whole knot of forces 0 to 12. */
const STARTS = [0, 1, 4, 7, 11, 17, 22, 28, 34, 41, 48, 56, 64];

/** Mean wind of each force, in whole knots; `to: null` is « and above ». */
export const BEAUFORT_ROWS: { force: number; from: number; to: number | null }[] = STARTS.map((from, force) => ({ force, from, to: force < 12 ? STARTS[force + 1] - 1 : null }));

const kmh = (kt: number) => Math.round(kt * 1.852);
const range = (from: number, to: number | null, below: string) => (to === null ? `${from} et plus` : to === 0 ? below : `${from} à ${to}`);

function beaufortTable(): HTMLElement {
  return h(
    'table.data-table.help__beaufort',
    null,
    h('caption.sr-only', null, 'Échelle de Beaufort : vent moyen en nœuds et en km/h'),
    h('thead', null, h('tr', null, ['Force', 'Nœuds', 'km/h'].map((t) => h('th', { scope: 'col' }, t)))),
    h(
      'tbody',
      null,
      BEAUFORT_ROWS.map(({ force, from, to }) =>
        h(
          'tr',
          null,
          h('th', { scope: 'row' }, `F${force} `, h('span.muted', null, beaufortName(force))),
          h('td', null, range(from, to, 'moins de 1')),
          h('td', null, range(kmh(from), to === null ? null : kmh(to), 'moins de 2'))
        )
      )
    )
  );
}

const list = (...items: (string | (Node | string)[])[]) => h('ul.about__list', null, items.map((i) => h('li', null, i)));
const b = (text: string) => h('strong', null, text);

function section(title: string, ...content: Node[]): HTMLElement {
  return h('details.help__section', null, h('summary', null, title), h('div.help__content', null, content));
}

export function createHelpDialog(openAbout: () => void): HTMLDialogElement {
  const toAbout = () => {
    dialog.close();
    openAbout();
  };
  const dialog: HTMLDialogElement = dialogShell(
    'Aide',
    h(
      'section.help__safety',
      { 'aria-labelledby': 'help-safety' },
      h('h3', { id: 'help-safety' }, 'Avant de partir en mer'),
      list(
        ['Lisez le ', officialLink('bulletin marine officiel'), '. Kornog montre des calculs de modèles que personne n’a relus, et n’émet aucune alerte.'],
        'Naviguez avec une carte marine officielle à jour. Dans Kornog, une profondeur peut être fausse, une roche ou une balise peut manquer.',
        'Pour les marées, prenez l’annuaire officiel (SHOM en France). Les heures et hauteurs affichées ici sont indicatives.',
        'En cas de danger en France : VHF canal 16, ou le 196 par téléphone.'
      )
    ),
    section(
      'Les gestes',
      list(
        [b('Voir un lieu : '), 'cherchez son nom, ou touchez la carte.'],
        [b('Changer d’heure : '), 'faites glisser la frise du bas, ou touchez ses flèches. Avec un lieu ouvert, la frise reste sous sa prévision.'],
        [b('Agrandir ou réduire un panneau : '), 'glissez ou touchez la barre en haut du panneau.'],
        [b('Changer ce que montre la carte : '), 'bouton Couches sur téléphone, colonne de gauche sur ordinateur.'],
        [b('Garder un lieu : '), 'touchez l’étoile de sa prévision. Il est ensuite dans les favoris.'],
        [b('Revenir en arrière : '), 'le bouton Retour ferme ce qui est ouvert, sans quitter Kornog.']
      )
    ),
    section(
      'Nœuds et Beaufort',
      h('p', null, 'Un nœud (nd) est un mille marin par heure, soit 1,85 km/h. La force Beaufort (F) range le vent moyen de 0 à 12. L’unité se change dans les Réglages.'),
      h('p', null, 'La direction dit d’où vient le vent : un vent de NO vient du nord-ouest. Les rafales peuvent dépasser le vent moyen de 40 %, parfois plus.'),
      beaufortTable()
    ),
    section(
      'Les couches',
      list(
        [b('Vent, rafales : '), 'la couleur donne la force, les traits qui bougent donnent la direction.'],
        [b('Mer : '), 'vagues, houle, mer du vent, courants, température de l’eau. La hauteur est la moyenne des plus hautes vagues : certaines peuvent être deux fois plus hautes.'],
        [b('Carte : '), 'terre, mer, profondeurs et balises, sans couleur météo. C’est une aide, pas une carte marine officielle.'],
        [b('Ensembles : '), 'la probabilité de précipitations, tirée de plusieurs calculs du même modèle.'],
        [b('Radar et satellite : '), 'des observations récentes, pas une prévision.']
      ),
      h('p', null, 'La légende, près de la frise, donne l’échelle des couleurs. Sur téléphone, la flèche à côté d’Outils ouvre aussi le choix du modèle.')
    ),
    section(
      'Jusqu’où croire une prévision',
      list(
        [b('Aujourd’hui et demain : '), 'le plus fiable. Près des côtes, le relief et la brise peuvent changer la force et la direction.'],
        [b('De 3 à 5 jours : '), 'une tendance. L’arrivée du vent peut se décaler de plusieurs heures.'],
        [b('Au-delà : '), 'une idée générale, qui ne suffit pas pour décider d’une sortie.']
      ),
      h('p', null, 'Comparez les modèles (onglet Modèles d’un lieu). S’ils disent la même chose, la prévision est plus sûre. S’ils se contredisent, préparez-vous au vent le plus fort.')
    ),
    section(
      'Pour naviguer et régater',
      list(
        [b('Fenêtre'), ' (onglet d’un lieu) : les heures qui respectent vos limites de vent, de mer et de pluie.'],
        [b('Météo sur un itinéraire : '), 'l’heure de passage et le vent à chaque étape.'],
        [b('Régate : '), 'procédure de départ, ligne, parcours, puis analyse de la course.'],
        [b('Zones hors ligne : '), 'enregistrez la zone au port, avant de perdre le réseau.']
      )
    ),
    section(
      'Kornog sur l’écran d’accueil',
      h('p', null, 'Sur iPhone, dans Safari : touchez Partager, puis « Sur l’écran d’accueil ». Sur Android, dans Chrome : menu, puis « Ajouter à l’écran d’accueil ».'),
      h('p', null, 'Une zone hors ligne enregistrée dans Safari n’est pas dans l’app de l’écran d’accueil : enregistrez-la depuis l’app.')
    ),
    h('button.btn.help__about', { type: 'button', onclick: toAbout }, 'Sources, licences et vie privée')
  );
  return dialog;
}
