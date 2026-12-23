/**
 * « Aide »: what Kornog must not be used for, then the gestures, the units, the layers and how far
 * to trust a forecast. Sections fold so the page stays short on a phone.
 */
import { L } from '../i18n';
import { officialLink } from '../panels/official';
import { beaufortName } from './cockpit-data';
import { dialogShell } from './dialogs';
import { h } from './dom';

/** First whole knot of forces 0 to 12. */
const STARTS = [0, 1, 4, 7, 11, 17, 22, 28, 34, 41, 48, 56, 64];

/** Mean wind of each force, in whole knots; `to: null` is « and above ». */
export const BEAUFORT_ROWS: { force: number; from: number; to: number | null }[] = STARTS.map((from, force) => ({ force, from, to: force < 12 ? STARTS[force + 1] - 1 : null }));

const kmh = (kt: number) => Math.round(kt * 1.852);
const range = (from: number, to: number | null, below: string) => (to === null ? L(`${from} et plus`, `${from} and over`) : to === 0 ? below : L(`${from} à ${to}`, `${from} to ${to}`));

function beaufortTable(): HTMLElement {
  return h(
    'table.data-table.help__beaufort',
    null,
    h('caption.sr-only', null, L('Échelle de Beaufort : vent moyen en nœuds et en km/h', 'Beaufort scale: mean wind in knots and in km/h')),
    h('thead', null, h('tr', null, ['Force', L('Nœuds', 'Knots'), 'km/h'].map((t) => h('th', { scope: 'col' }, t)))),
    h(
      'tbody',
      null,
      BEAUFORT_ROWS.map(({ force, from, to }) =>
        h(
          'tr',
          null,
          h('th', { scope: 'row' }, `F${force} `, h('span.muted', null, beaufortName(force))),
          h('td', null, range(from, to, L('moins de 1', 'under 1'))),
          h('td', null, range(kmh(from), to === null ? null : kmh(to), L('moins de 2', 'under 2')))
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
    L('Aide', 'Help'),
    h(
      'section.help__safety',
      { 'aria-labelledby': 'help-safety' },
      h('h3', { id: 'help-safety' }, L('Avant de partir en mer', 'Before you put to sea')),
      list(
        [L('Lisez le ', 'Read the '), officialLink(L('bulletin marine officiel', 'official shipping forecast')), L('. Kornog montre des calculs de modèles que personne n’a relus, et n’émet aucune alerte.', '. Kornog shows model output that nobody has checked, and issues no warnings.')],
        L('Naviguez avec une carte marine officielle à jour. Dans Kornog, une profondeur peut être fausse, une roche ou une balise peut manquer.', 'Navigate with an up-to-date official nautical chart. In Kornog a depth can be wrong, and a rock or a mark can be missing.'),
        L('Pour les marées, prenez l’annuaire officiel (SHOM en France). Les heures et hauteurs affichées ici sont indicatives.', 'For tides, use the official tide tables (SHOM in France). The times and heights shown here are only a guide.'),
        L('En cas de danger en France : VHF canal 16, ou le 196 par téléphone.', 'In danger in France: VHF channel 16, or 196 by phone.')
      )
    ),
    section(
      L('Les gestes', 'Gestures'),
      list(
        [b(L('Voir un lieu : ', 'See a place: ')), L('cherchez son nom, ou touchez la carte.', 'search for its name, or tap the map.')],
        [b(L('Changer d’heure : ', 'Change the time: ')), L('faites glisser la frise du bas, ou touchez ses flèches. Avec un lieu ouvert, la frise reste sous sa prévision.', 'drag the timeline at the bottom, or tap its arrows. With a place open, the timeline stays below its forecast.')],
        [b(L('Agrandir ou réduire un panneau : ', 'Make a panel larger or smaller: ')), L('glissez ou touchez la barre en haut du panneau.', 'drag or tap the bar at the top of the panel.')],
        [b(L('Changer ce que montre la carte : ', 'Change what the map shows: ')), L('bouton Couches sur téléphone, colonne de gauche sur ordinateur.', 'Layers button on a phone, left-hand column on a computer.')],
        [b(L('Votre port : ', 'Your port: ')), L('touchez la maison dans la fiche d’un lieu. Kornog s’ouvre ensuite dessus et compare vos favoris. Il se change aussi dans les Réglages.', 'tap the house in the panel of a place. Kornog then opens on it and compares your favourites. You can also change it in Settings.')],
        [b(L('Garder un lieu : ', 'Keep a place: ')), L('touchez l’étoile de sa prévision. Il est ensuite dans les favoris.', 'tap the star of its forecast. It is then in your favourites.')],
        [b(L('Revenir en arrière : ', 'Go back: ')), L('le bouton Retour ferme ce qui est ouvert, sans quitter Kornog.', 'the Back button closes what is open, without leaving Kornog.')],
        [b(L('Au clavier : ', 'With a keyboard: ')), L('Tab passe d’une commande à la suivante et « / » va à la recherche. Sur la carte, les flèches la déplacent, + et − zooment, Entrée ouvre la prévision de son centre ou, avec un outil ouvert, y pose un point. Échap ferme ce qui est ouvert.', 'Tab goes from one control to the next and “/” goes to the search. On the map, the arrow keys move it, + and − zoom, Enter opens the forecast of its centre or, with a tool open, places a point there. Escape closes what is open.')]
      )
    ),
    section(
      L('Nœuds et Beaufort', 'Knots and Beaufort'),
      h('p', null, L('Un nœud (nd) est un mille marin par heure, soit 1,85 km/h. La force Beaufort (F) range le vent moyen de 0 à 12. L’unité se change dans les Réglages.', 'One knot (kn) is one nautical mile per hour, or 1.85 km/h. Beaufort force (F) ranks the mean wind from 0 to 12. You can change the unit in Settings.')),
      h('p', null, L('Une rafale est une hausse brève du vent, de quelques secondes, au-dessus du vent moyen.', 'A gust is a brief rise of the wind, a few seconds long, above the mean wind.')),
      h('p', null, L('La direction dit d’où vient le vent : un vent de NO vient du nord-ouest. Les rafales peuvent dépasser le vent moyen de 40 %, parfois plus.', 'The direction says where the wind comes from: a NW wind blows from the north-west. Gusts can be 40% stronger than the mean wind, sometimes more.')),
      beaufortTable()
    ),
    section(
      L('Les couches', 'Layers'),
      list(
        [b(L('Vent, rafales : ', 'Wind, gusts: ')), L('la couleur donne la force, les traits qui bougent donnent la direction.', 'the colour gives the strength, the moving streaks give the direction.')],
        [b(L('Mer : ', 'Sea: ')), L('vagues, houle, mer du vent, courants, température de l’eau. La hauteur est la moyenne des plus hautes vagues : certaines peuvent être deux fois plus hautes.', 'waves, swell, wind sea, currents, water temperature. The height is the average of the highest waves: some can be twice as high.')],
        [b(L('Carte : ', 'Chart: ')), L('terre, mer, profondeurs et balises, sans couleur météo. C’est une aide, pas une carte marine officielle.', 'land, sea, depths and marks, without weather colours. It is an aid, not an official nautical chart.')],
        [b(L('Ensembles : ', 'Ensembles: ')), L('la probabilité de précipitations, tirée de plusieurs calculs du même modèle.', 'the chance of precipitation, taken from several runs of the same model.')],
        [b(L('Radar et satellite : ', 'Radar and satellite: ')), L('des observations récentes, pas une prévision.', 'recent observations, not a forecast.')]
      ),
      list(
        [b(L('Houle\u00a0: ', 'Swell: ')), L('La houle, ce sont des vagues longues et régulières, levées par un vent lointain, qui continuent quand le vent est tombé.', 'Swell is long, regular waves raised by a distant wind, which carry on after the wind has dropped.')],
        [b(L('Période\u00a0: ', 'Period: ')), L('La période est le nombre de secondes entre deux crêtes qui passent au même endroit\u00a0: plus elle est longue, plus la vague porte d’énergie.', 'The period is the number of seconds between two crests passing the same spot: the longer it is, the more energy the wave carries.')],
        [b(L('Coefficient de marée\u00a0: ', 'Tidal coefficient: ')), L('Le coefficient de marée (en France, de 20 à 120) dit l’ampleur de la marée\u00a0: vers 95, en vive-eau, l’eau monte, descend et court bien plus que vers 45, en morte-eau.', 'The tidal coefficient (used in France, from 20 to 120) says how big the tide is: around 95, at springs, the water rises, falls and runs far more than around 45, at neaps.')]
      ),
      h('p', null, L('La légende, près de la frise, donne l’échelle des couleurs. Sur téléphone, la flèche à côté d’Outils ouvre aussi le choix du modèle.', 'The legend, near the timeline, gives the colour scale. On a phone, the arrow next to Tools also opens the choice of model.'))
    ),
    section(
      L('Jusqu’où croire une prévision', 'How far to trust a forecast'),
      list(
        [b(L('Aujourd’hui et demain : ', 'Today and tomorrow: ')), L('le plus fiable. Près des côtes, le relief et la brise peuvent changer la force et la direction.', 'the most reliable. Near the coast, high ground and sea breezes can change the strength and the direction.')],
        [b(L('De 3 à 5 jours : ', '3 to 5 days: ')), L('une tendance. L’arrivée du vent peut se décaler de plusieurs heures.', 'a trend. The wind can arrive several hours earlier or later.')],
        [b(L('Au-delà : ', 'Beyond that: ')), L('une idée générale, qui ne suffit pas pour décider d’une sortie.', 'a general idea, not enough to decide on a trip.')]
      ),
      h('p', null, L('Comparez les modèles (dernier onglet d’un lieu, avec les ensembles et le sondage). S’ils disent la même chose, la prévision est plus sûre. S’ils se contredisent, préparez-vous au vent le plus fort.', 'Compare the models (last tab of a place, with the ensembles and the sounding). If they agree, the forecast is more certain. If they disagree, prepare for the strongest wind.'))
    ),
    section(
      L('Pour naviguer et régater', 'For cruising and racing'),
      list(
        [b(L('Quand sortir ?', 'When to go?')), L(' (onglet d’un lieu) : les heures qui respectent vos limites de vent, de mer et de pluie.', ' (tab of a place): the hours that stay within your limits for wind, sea and rain.')],
        [b(L('Itinéraire : ', 'Route: ')), L('l’heure de passage et le vent à chaque étape. « Naviguer » suit ensuite la route au GPS.', 'the time you pass each waypoint, and the wind there. “Navigate” then follows the route by GPS.')],
        [b(L('Mouillage : ', 'Anchor: ')), L('la longueur de chaîne, puis l’alarme si le bateau dérape.', 'the length of chain, then the alarm if the boat drags.')],
        [b(L('Vue cockpit : ', 'Cockpit view: ')), L('le vent et la route en gros chiffres (touche C au clavier).', 'the wind and the course in large figures (C key on a keyboard).')],
        [b(L('Comparer deux modèles : ', 'Compare two models: ')), L('la carte coupée en deux, un modèle de chaque côté. Sur téléphone, dans Couches ; sur ordinateur, en touchant le nom du modèle.', 'the map cut in two, one model on each side. On a phone, in Layers; on a computer, by clicking the name of the model.')],
        [b(L('Régate : ', 'Race: ')), L('procédure de départ, ligne, parcours, puis analyse de la course.', 'starting sequence, line, course, then analysis of the race.')],
        [b(L('Zones hors ligne : ', 'Offline areas: ')), L('enregistrez la zone au port, avant de perdre le réseau.', 'save the area in harbour, before you lose the network.')]
      )
    ),
    section(
      L('Kornog sur l’écran d’accueil', 'Kornog on the home screen'),
      h('p', null, L('Sur iPhone, dans Safari : touchez Partager, puis « Sur l’écran d’accueil ». Sur Android, dans Chrome : menu, puis « Ajouter à l’écran d’accueil ».', 'On iPhone, in Safari: tap Share, then “Add to Home Screen”. On Android, in Chrome: menu, then “Add to Home screen”.')),
      h('p', null, L('Une zone hors ligne enregistrée dans Safari n’est pas dans l’app de l’écran d’accueil : enregistrez-la depuis l’app.', 'An offline area saved in Safari is not in the home screen app: save it from the app.'))
    ),
    h('button.btn.help__about', { type: 'button', onclick: toAbout }, L('Sources, licences et vie privée', 'Sources, licences and privacy'))
  );
  return dialog;
}
