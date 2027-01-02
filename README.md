<p align="center"><img src="public/icons/icon-192.png" width="96" height="96" alt="Logo Kornog"></p>

# Kornog

[English version](README.en.md)

Carte météo animée pour la voile, libre et gratuite : **https://ronan-k.github.io/kornog/**

*Kornog*, c'est le vent d'ouest en breton : celui qui amène la météo sur la Bretagne. Kornog fonctionne entièrement dans le navigateur, sur téléphone et sur ordinateur, sans compte, sans publicité et sans serveur à nous.

> **Avant de partir en mer.** Kornog ne remplace ni le bulletin marine officiel, ni la carte marine officielle, ni l'annuaire des marées. Ses profondeurs peuvent être fausses, une roche ou une balise peut manquer. Voir [Limites et sécurité](#limites-et-sécurité).

**Sommaire** : [Prise en main](#prise-en-main) · [Sur l'écran d'accueil](#sur-lécran-daccueil) · [Pour la voile](#pour-la-voile) · [Zones hors ligne](#zones-hors-ligne) · [Limites et sécurité](#limites-et-sécurité) · [Sources et licences](#sources-et-licences) · [Pour les développeurs](#pour-les-développeurs)

<p align="center">
  <img src="docs/screenshots/vent.jpg" width="230" alt="Carte du vent sur la Bretagne sud, avec la frise des heures en bas">
  <img src="docs/screenshots/lieu.jpg" width="230" alt="Prévision d'un lieu : vent du moment, mer, pluie, la journée en une phrase et heure par heure">
  <img src="docs/screenshots/carte.jpg" width="230" alt="Vue carte : terre, profondeurs par couleur et balises à l'entrée de La Trinité-sur-Mer">
</p>

*Le vent, la prévision d'un lieu, la vue carte. Captures du 23 décembre 2026.*

## Prise en main

| Pour | Faites |
|---|---|
| voir la prévision d'un lieu | cherchez son nom, ou touchez la carte |
| aller vers une bouée ou une balise | cherchez son nom (« cardinale … », « balise … »), dans la recherche ou les champs de l’itinéraire |
| changer d'heure | faites glisser la frise du bas, ou touchez ses flèches |
| changer ce que montre la carte | **Couches** sur téléphone, colonne de gauche sur ordinateur |
| savoir quand sortir | l'onglet **Quand sortir ?** d'un lieu |
| tracer une route, puis la suivre au GPS | **Itinéraire**, puis **Naviguer** |
| ouvrir un outil | **Outils** sur téléphone, barre du haut sur ordinateur |
| comparer deux modèles sur la carte | **Couches** sur téléphone, le nom du modèle sur ordinateur |
| garder un lieu | touchez l'étoile de sa prévision |
| changer les unités ou le thème | **Outils**, puis **Réglages** (sur ordinateur : **Plus**) |
| relire ces explications | **Outils**, puis **Aide** (sur ordinateur : **Plus**) |

Sur téléphone, la prévision d'un lieu s'ouvre en bas de l'écran. Glissez la barre en haut du panneau pour l'agrandir ou le réduire. Tant qu'il n'est pas en plein écran, la frise reste dessous : vous changez d'heure en gardant la carte et le vent du lieu sous les yeux.

La flèche à côté d'**Outils** ouvre le choix du modèle et la légende complète.

## Sur l'écran d'accueil

Kornog s'ouvre alors en plein écran, comme une app, et démarre sans réseau après une première visite.

- **iPhone** : ouvrez Kornog dans Safari, touchez Partager, puis « Sur l'écran d'accueil ».
- **Android** : ouvrez Kornog dans Chrome, touchez le menu, puis « Ajouter à l'écran d'accueil ».

Sur iPhone, Safari et l'app de l'écran d'accueil ne partagent pas leurs données : enregistrez vos favoris et vos zones hors ligne dans celle que vous utiliserez en mer.

## Pour la voile

- **Prévision d'un lieu.** En tête, le vent du moment, la mer, la pluie, la journée en une phrase et les 24 heures à venir ; dessous, le tableau heure par heure et les graphiques. Si vous déplacez la frise ou touchez une heure du tableau, la tuile du haut montre cette heure et nomme son jour (« Demain, 15 h »). L'onglet **Quand sortir ?** donne les heures qui respectent vos limites de vent, de mer et de pluie ; l'onglet **Mer**, les vagues, la houle, la marée avec son coefficient et le courant près des passages connus ; l'onglet **Modèles**, la comparaison des modèles, les ensembles et le sondage. La qualité de l'air, l'UV et les pollens se déplient dans **Prévision**. Les jours à force 7 ou plus sont signalés.
- **Balises.** Les bouées, balises et phares apparaissent d'eux-mêmes quand vous zoomez, sur toutes les couches. Un interrupteur les masque.
- **Carte.** La couche **Carte** remplace les couleurs météo par la terre, la mer, les profondeurs et les balises. Vous pouvez y ajouter les flèches de vent. C'est une aide, pas une carte marine officielle.
- **Itinéraire.** Posez vos étapes sur la carte, ou importez un fichier GPX. Kornog :
  - contourne la côte dessinée et se tient à l'écart des roches, épaves et hauts-fonds connus d'OpenStreetMap ; ce qui reste trop près du tracé est nommé, tronçon par tronçon ;
  - donne l'heure de passage, le vent rencontré et l'allure, selon les polaires de votre bateau ;
  - signale la nuit, et le courant contraire dans les passages connus ;
  - compare les heures de départ sur 5 jours, d'après vos propres limites de vent et de mer ;
  - peut chercher une route optimisée.

  Le tracé reste indicatif : il ne connaît ni les fonds, ni les ponts, ni les zones réglementées.

  <p align="center"><img src="docs/screenshots/itineraire.jpg" width="720" alt="Itinéraire de la rade de Brest à la baie de Douarnenez : le tracé contourne la presqu'île de Crozon, le trajet direct reste en pointillé, le plan de passage signale la nuit et le courant du goulet"></p>
- **Naviguer.** Se lance depuis l'itinéraire. Cap et distance vers la prochaine étape, vitesse et route du GPS, mouillage (combien de chaîne selon la marée et les rafales, cercle d'évitage, puis alarme), journal de bord avec export GPX. Après une régate côtière, « Régate idéale » compare la trace à la meilleure route de votre bateau dans le vent prévu ce jour-là. Gardez Kornog ouvert et l'écran allumé : fermé, il ne peut pas sonner.
- **Régate.** Un écran à cinq onglets, à lire sur le pont :
  - **Départ** : compte à rebours, pavillons, ligne et temps pour la rejoindre ;
  - **Parcours** : marques, sens de passage, parcours enregistrés ;
  - **Bord** : prochaine bouée donnée au moment d'y aller (sur la carte, ou par son cap), vitesse par rapport à la cible, angle, laylines ;
  - **Vent** : vent mesuré sur vos deux bords, bascules, prévision ;
  - **Analyse** : la course relue après l'arrivée.

  Après une fermeture ou un rechargement, « Reprendre » rouvre la régate en cours.

  <p align="center"><img src="docs/screenshots/regate.jpg" width="230" alt="Écran de régate, onglet Départ : compte à rebours de 5 minutes, ligne à relever depuis le bateau"></p>

## Zones hors ligne

Pour naviguer au-delà de la couverture mobile, « Zones hors ligne » enregistre la zone que montre la carte.

<p align="center"><img src="docs/screenshots/hors-ligne.jpg" width="230" alt="Fenêtre Zones hors ligne : nom, durée de prévision, modèle, couches et poids estimé du téléchargement"></p>

**Ce qui est enregistré :**

- le fond de carte de la zone, jusqu'au zoom que permettent les limites ;
- le vent et, au choix, les rafales et les vagues, sur 48 h ou 24 h ;
- les balises, phares et dangers connus d'OpenStreetMap (les profondeurs ne sont pas enregistrées) ;
- la prévision des favoris et des étapes d'itinéraire situés dans la zone.

**Les limites :**

- fond de carte : 3 000 tuiles et 50 Mo par région ;
- météo : 150 Mo par région ;
- 12 lieux par région ;
- 500 Mo pour l'ensemble des régions ;
- prévision de 48 h ou 24 h.

Les champs météo sont téléchargés entiers : réduire la zone ne réduit pas leur poids. Avec le modèle ECMWF, les rafales viennent d'une grille de 9 km très lourde et dépassent la limite : décochez « Rafales » ou choisissez AROME.

Un téléchargement est toujours lancé par vous : rien n'est rafraîchi en arrière-plan. Une région dont la prévision est passée est gardée, signalée « Périmée » : elle n'est jamais présentée comme la prévision du moment. Hors ligne, chaque valeur porte sa date de téléchargement, et ce qui n'a pas été enregistré est annoncé comme tel.

**Hors de la zone enregistrée, sans réseau**, la vue carte ne montre que ce que l'appareil possède :

- une zone **grise** n'a pas de carte du tout : ce gris n'est ni la terre ni la mer ;
- autour d'une zone enregistrée, la côte vient d'une carte à plus petite échelle : la légende indique « Carte peu détaillée ici », des îles et des roches peuvent manquer.

Au retour du réseau, la carte se complète d'elle-même.

## Limites et sécurité

- **Pas une carte marine.** Les profondeurs viennent d'une grille européenne d'un point tous les 115 m : une roche ou un seuil entre deux points n'apparaît pas. Elles sont comptées depuis la plus basse mer astronomique, marée non comprise. Naviguez avec une carte officielle à jour.
- **Pas un bulletin officiel.** Kornog montre des calculs de modèles que personne n'a relus, et n'émet aucune alerte. Lisez le bulletin marine officiel avant chaque sortie.
- **Marées indicatives.** Pour les heures et les hauteurs, prenez l'annuaire du SHOM.
- **Fiabilité.** Aujourd'hui et demain sont les jours les plus sûrs. De 3 à 5 jours, c'est une tendance. Au-delà, une idée générale. Près des côtes, le relief et la brise peuvent changer le vent.
- **Secours en France** : VHF canal 16, ou le 196 par téléphone.
- **Vie privée.** Votre position reste sur l'appareil. Pour la prévision « à ma position », seul un point arrondi à environ 5 km est envoyé à Open-Meteo. Pour le vent observé, winds.mobi reçoit un point arrondi à environ 10 km, ou la zone que montre la carte.
- **Quota.** L'offre gratuite d'Open-Meteo est limitée, et réservée à un usage non commercial. Kornog reste sous ces limites, appareil par appareil ; si l'une est atteinte, un message indique le délai d'attente. Les cartes ne comptent pas dans ce quota.
- **Radar.** Mondial mais peu détaillé (RainViewer), détaillé en Allemagne (DWD) et aux États-Unis (NOAA). Sur le reste de l'Europe, une estimation par satellite (EUMETSAT) le remplace.

## Toutes les fonctions

- **Carte animée.** Le vent est dessiné en particules (GPU), avec une transition douce entre les heures. Environ 45 couches couvrent le vent, la température, la pluie et la neige, les nuages, les orages, la pression, la mer et la qualité de l'air. S'y ajoutent des niveaux d'altitude (de 925 à 200 hPa), des isolignes (pression, température, géopotentiel) et un globe 3D.
- **Modèles.**
  - Mondiaux : ECMWF IFS 9 km, GFS, ARPEGE, UKMO, GEM, JMA, CMA.
  - IA : ECMWF AIFS, NOAA AIGFS.
  - Régionaux : AROME, ICON-CH, UKV, HRRR, NBM, etc.
  - Mer : vagues, houle, courants, température de l'eau.
  - Air : CAMS.
  - Probabilités issues des ensembles.

  Chaque modèle affiche sa grille, l'heure de son run et s'il fournit la couche demandée.
- **Frise temporelle.**
  - Pas d'une heure, ou de trois heures selon le modèle et l'échéance (la frise le dit), jusqu'à 16 jours.
  - Les nuits sont ombrées pour le lieu au centre de la carte.
  - Un repère marque l'endroit où une prévision plus ancienne prend le relais.
  - Elle se pilote au clavier.
- **Prévision d'un point** (clic sur la carte) :
  - météogramme sur 16 jours ;
  - comparaison de 6 modèles ;
  - ensembles (panaches, probabilités de dépasser un seuil) ;
  - sondage Skew-T ;
  - mer ;
  - qualité de l'air et pollens.
- **Outils** : favoris (export et import), position, itinéraire, mouillage, régate, zones hors ligne ; puis vue cockpit (gros chiffres), mesure de distance, partage de la vue par lien.
- **Comparer deux modèles** : la carte coupée en deux, un modèle de chaque côté.
- **Observations** : radar et satellite récents, avec la couverture et l'âge de chaque image.
- **Vent observé** : les stations côtières les plus proches d'un lieu (moyen, rafales, direction, heure), comparées à la prévision de la même heure ; sur la carte à partir du zoom 8 ; le niveau mesuré près d'un marégraphe.
- **Accessibilité** :
  - navigation au clavier ;
  - couleurs adaptées aux daltoniens ;
  - animations réduites ;
  - tableau de valeurs pour chaque graphique ;
  - police Atkinson Hyperlegible.
- **Mode hors ligne** : l'application démarre sans réseau, affiche les dernières prévisions consultées et lit les zones enregistrées (voir [Zones hors ligne](#zones-hors-ligne)).

Ce que Kornog ne propose pas, faute de source ouverte utilisable depuis un navigateur : webcams, foudre en direct, suivi des avions, cartes du modèle ICON. ICON reste disponible en prévision d'un point et en comparaison.

## Sources et licences

| Données | Source | Licence ou condition |
|---|---|---|
| Prévisions et cartes des modèles | [Open-Meteo](https://open-meteo.com/), à partir de ECMWF, NOAA, Météo-France, DWD, Met Office et d'autres services | CC BY 4.0, accès gratuit non commercial |
| Vent observé | balises [OpenWindMap](https://openwindmap.org) (© les contributeurs du réseau), FFVL, aéroports (METAR, aviationweather.gov) et MétéoSuisse, via [winds.mobi](https://winds.mobi) ; les balises Holfuy ne sont pas reprises | licence communautaire OpenWindMap ; Licence Ouverte 2.0 ; domaine public ; données ouvertes. winds.mobi interdit tout usage payant |
| Niveau observé | marégraphes [REFMAR](https://doi.org/10.17183/REFMAR#RONIM) (Shom et partenaires) | Licence Ouverte 2.0 |
| Radar | [RainViewer](https://www.rainviewer.com/), DWD, NOAA, EUMETSAT | selon le fournisseur |
| Satellite | NASA GIBS, EUMETSAT | selon le fournisseur |
| Fond de carte | [OpenFreeMap](https://openfreemap.org/), © OpenMapTiles, données [OpenStreetMap](https://www.openstreetmap.org/copyright) | attribution |
| Balises et phares | [OpenSeaMap](https://www.openseamap.org/) | attribution |
| Balises et dangers enregistrés sur l'appareil, dangers le long d'un itinéraire | contributeurs [OpenStreetMap](https://www.openstreetmap.org/copyright) | ODbL |
| Vitesses des modèles de bateaux | certificats publics de l'[ORC](https://orc.org/) (2019 à 2024) ; médianes par modèle calculées par Kornog avec `scripts/build-boats.py`, sans nom de bateau ni de propriétaire | source citée ; ce n'est pas un produit de l'ORC |
| Profondeurs | [EMODnet Bathymetry Consortium](https://emodnet.ec.europa.eu/en/bathymetry) (2024) | CC BY 4.0 |
| Marées de 26 ports français vérifiés, et de 56 autres ports indicatifs (Méditerranée, outre-mer) | constantes harmoniques [TICON-4](https://doi.org/10.17882/109129) (Hart-Davis et al., 2025) ; niveaux de référence du [Shom](https://doi.org/10.17183/MAREE_COURANTS_RAM) pour les 26 premiers | CC BY 4.0 ; Licence Ouverte 2.0 |
| Balises détaillées, à l’essai | [Open Waters: Seamap](https://openwaters.io/charts/seamap), données [OpenStreetMap](https://www.openstreetmap.org/copyright) | ODbL, usage non commercial du service |
| Lune | bibliothèque [Almanac](https://openwaters.io/sky/) (Open Water Software), calculée sur l’appareil | MIT |
| Courants de marée dans les passages | [Shom](https://doi.org/10.17183/ATLASCOURANTS2D_NETCDF), atlas de courants de marée 2D (2026) | Licence Ouverte 2.0 |

Le code est sous licence GPL-2.0, imposée par la bibliothèque de rendu `@openmeteo/weather-map-layer`. La police Atkinson Hyperlegible Next est sous licence SIL Open Font License. Le détail est dans l'application : **Aide**, puis « Sources, licences et vie privée ».

Auteur : ronan-k.

---

## Pour les développeurs

TypeScript strict, Vite et MapLibre, sans framework d'interface. Le code du premier écran est dans `src/main.ts` ; tout ce qui a besoin de la carte est chargé juste après, depuis `src/map-part.ts`.

### Lancer en local

Il faut Node.js 22 ou plus récent.

```bash
npm install
```

```bash
npm run dev
```

L'adresse s'affiche dans le terminal (par défaut http://localhost:5173). Pour choisir un autre port :

```bash
PORT=5188 npm run dev
```

### Vérifier

```bash
npm run test
```

```bash
npm run licenses
```

```bash
npm run build
```

```bash
npm run e2e
```

- `npm run test` lance les tests unitaires (Vitest).
- `npm run licenses` vérifie que toutes les dépendances livrées sont compatibles avec la GPL-2.0.
- `npm run build` vérifie les types et produit le site statique dans `dist/`.
- `npm run e2e` construit le site puis lance les tests de bout en bout (Playwright) dessus, y compris le bulletin pour la voile d'un point côtier et une zone hors ligne près de Brest (environ 26 Mo téléchargés). Ils interrogent les vrais services : il faut du réseau et une carte graphique (les options de lancement visent macOS : `--use-angle=metal`).

La première fois, Playwright demande d'installer son navigateur :

```bash
npx playwright install chromium-headless-shell
```

### Publier sur GitHub Pages

Le dossier `dist/` est un site statique complet, aux chemins relatifs : il fonctionne à la racine d'un domaine comme dans un sous-dossier (`https://<compte>.github.io/<depot>/`).

1. Construire le site : `npm run build`.
2. Publier le contenu de `dist/` sur la branche servie par GitHub Pages, par exemple `gh-pages`. Le fichier `.nojekyll` est déjà inclus.
3. Dans les réglages du dépôt, rubrique Pages, choisir cette branche comme source.

Il n'y a rien à configurer côté serveur. MapLibre lance un worker : le build le livre comme un fichier à part (`maplibre-gl-worker-*.mjs` dans `dist/assets/`) ; ce fichier doit être publié avec le reste. GitHub Pages ne peut pas envoyer les en-têtes d'isolation inter-origines (COOP et COEP) ; le service worker (`public/sw.js`) les ajoute lui-même. La première visite s'affiche sans cette isolation ; les suivantes l'ont. La page n'est jamais rechargée toute seule.

### Changer de design system

Toute l'apparence passe par les variables de `src/styles/tokens.css` : couleurs, typographie, espacements, rayons, ombres, mouvements et couleurs des séries de graphiques. Les autres feuilles de style n'utilisent que ces variables.

Pour appliquer un autre design system, il suffit de remplacer les valeurs de ce fichier. Le thème sombre est défini dans le même fichier, sous `:root[data-theme='dark']`.

Les palettes des couches météo sont à part, dans `src/layers/palettes.ts`. Ce sont des échelles scientifiques, avec une variante pour les daltoniens : elles n'ont pas vocation à suivre une charte graphique.

### Vérifier le hors-ligne sur iPhone

Avec iOS 18.4 ou plus récent, dans Safari et dans l'app de l'écran d'accueil :

1. Au port, en Wi-Fi, dans l'app où la zone servira (une zone enregistrée dans Safari n'est pas dans l'app de l'écran d'accueil) : ouvrir « Zones hors ligne », enregistrer la zone visible, vérifier la taille annoncée, laisser finir ; l'écran reste allumé.
2. Changer d'app pendant le téléchargement puis revenir : il reprend et le compteur ne repart pas de zéro.
3. Passer en mode avion, fermer puis rouvrir l'app : le badge « Hors ligne » apparaît, le fond de carte et le vent s'affichent, la bande sur la frise correspond à la fin annoncée dans la liste, la prévision d'un favori porte sa date hors ligne.
4. Avancer au-delà de la zone téléchargée : le message « non téléchargé » apparaît et aucun champ n'est dessiné.
5. Supprimer la région : l'espace disponible affiché dans la fenêtre remonte.
