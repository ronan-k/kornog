<p align="center"><img src="public/icons/icon-192.png" width="96" height="96" alt="Logo Kornog"></p>

# Kornog

*Kornog*, c’est le vent d’ouest en breton : celui qui amène la météo sur la Bretagne.

Carte météo animée, libre et gratuite, qui fonctionne entièrement dans le navigateur. Elle n'a ni serveur, ni compte, ni clé d'API, ni GitHub Action. Toutes les données viennent directement de sources ouvertes :

- **Open-Meteo** : cartes des modèles et prévisions détaillées.
- **RainViewer, DWD, NOAA, EUMETSAT** : radar.
- **NASA GIBS, EUMETSAT** : satellite.
- **OpenFreeMap** : fond de carte.

## Ce que fait Kornog

### Pour la voile

Kornog est pensé d'abord pour les navigateurs :

- **Nœuds par défaut** pour le vent (réglable : km/h, m/s, Beaufort, mph), milles nautiques sur les itinéraires en bateau.
- **Bulletin pour la voile** (onglet Mer d'un point) : une ligne par jour avec le vent (direction, mini–maxi, force Beaufort), les rafales, la hauteur de mer et la houle la plus forte (hauteur, période, provenance). Les jours à force 7 ou plus sont signalés : c'est le seuil des bulletins météo spéciaux côtiers. Si la prévision de vent manque, le bulletin le dit au lieu d'annoncer « pas de force 7 ».
- **Marée** : courbe de hauteur d'eau et heures des pleines et basses mers, calculées à partir du niveau de la mer d'Open-Meteo. C'est indicatif : ça ne remplace pas l'annuaire des marées du SHOM.
- **Itinéraire en bateau** : vitesse en nœuds, heure de passage à chaque point, vent rencontré et allure (près, travers, largue, vent arrière) calculée sur le cap de chaque segment, avec un avertissement quand il faudra tirer des bords.
- **Flèches de vent** sur la carte, en plus des particules, avec une épaisseur qui suit la force.
- **Données périmées signalées** : une prévision servie depuis le cache (réseau coupé, quota atteint) porte toujours un bandeau avec sa date.

### Toutes les fonctions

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
  - Pas horaire, jusqu'à 16 jours selon le modèle.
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
- **Outils** : recherche de lieu, favoris (export et import), mesure de distance, météo le long d'un itinéraire, comparaison de deux modèles en rideau, partage de la vue par lien.
- **Observations** : radar et satellite récents, avec la couverture et l'âge de chaque image.
- **Accessibilité** :
  - navigation au clavier ;
  - couleurs adaptées aux daltoniens ;
  - animations réduites ;
  - tableau de valeurs pour chaque graphique ;
  - police Atkinson Hyperlegible.
- **Mode hors ligne** : l'application démarre sans réseau, affiche les dernières prévisions consultées et lit les zones enregistrées (voir [Zones hors ligne](#zones-hors-ligne)).

Ce que Kornog ne propose pas, faute de source ouverte utilisable depuis un navigateur : webcams, foudre en direct, suivi des avions, cartes du modèle ICON. ICON reste disponible en prévision d'un point et en comparaison.

## Zones hors ligne

Pour naviguer au-delà de la couverture mobile, « Zones hors ligne » enregistre la zone que montre la carte.

**Ce qui est enregistré :**

- le fond de carte de la zone, jusqu'au zoom que permettent les limites ;
- le vent et, au choix, les rafales et les vagues, sur 48 h ou 24 h ;
- la prévision des favoris et des étapes d'itinéraire situés dans la zone.

**Les limites :**

- fond de carte : 3 000 tuiles et 50 Mo par région ;
- météo : 150 Mo par région ;
- 12 lieux par région ;
- 500 Mo pour l'ensemble des régions ;
- prévision de 48 h ou 24 h.

Les champs météo sont téléchargés entiers : réduire la zone ne réduit pas leur poids. Avec le modèle ECMWF, les rafales viennent d'une grille de 9 km très lourde et dépassent la limite : décochez « Rafales » ou choisissez AROME.

Un téléchargement est toujours lancé par vous : rien n'est rafraîchi en arrière-plan. Une région dont la prévision est passée est gardée, signalée « Périmée » : elle n'est jamais présentée comme la prévision du moment. Hors ligne, chaque valeur porte sa date de téléchargement, et ce qui n'a pas été enregistré est annoncé comme tel.

### Vérifier sur iPhone

Avec iOS 18.4 ou plus récent, dans Safari et dans l'app de l'écran d'accueil :

1. Au port, en Wi-Fi, dans l'app où la zone servira (une zone enregistrée dans Safari n'est pas dans l'app de l'écran d'accueil) : ouvrir « Zones hors ligne », enregistrer la zone visible, vérifier la taille annoncée, laisser finir ; l'écran reste allumé.
2. Changer d'app pendant le téléchargement puis revenir : il reprend et le compteur ne repart pas de zéro.
3. Passer en mode avion, fermer puis rouvrir l'app : le badge « Hors ligne » apparaît, le fond de carte et le vent s'affichent, la bande sur la frise correspond à la fin annoncée dans la liste, la prévision d'un favori porte sa date hors ligne.
4. Avancer au-delà de la zone téléchargée : le message « non téléchargé » apparaît et aucun champ n'est dessiné.
5. Supprimer la région : l'espace disponible affiché dans la fenêtre remonte.

## Lancer en local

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

## Vérifier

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

## Publier sur GitHub Pages

Le dossier `dist/` est un site statique complet, aux chemins relatifs : il fonctionne à la racine d'un domaine comme dans un sous-dossier (`https://<compte>.github.io/<depot>/`).

1. Construire le site : `npm run build`.
2. Publier le contenu de `dist/` sur la branche servie par GitHub Pages, par exemple `gh-pages`. Le fichier `.nojekyll` est déjà inclus.
3. Dans les réglages du dépôt, rubrique Pages, choisir cette branche comme source.

Il n'y a rien à configurer côté serveur. MapLibre lance un worker : le build le livre comme un fichier à part (`maplibre-gl-worker-*.mjs` dans `dist/assets/`) ; ce fichier doit être publié avec le reste. GitHub Pages ne peut pas envoyer les en-têtes d'isolation inter-origines (COOP et COEP) ; le service worker (`public/sw.js`) les ajoute lui-même. La première visite recharge donc la page une fois.

## Changer de design system

Toute l'apparence passe par les variables de `src/styles/tokens.css` : couleurs, typographie, espacements, rayons, ombres, mouvements et couleurs des séries de graphiques. Les autres feuilles de style n'utilisent que ces variables.

Pour appliquer un autre design system, il suffit de remplacer les valeurs de ce fichier. Le thème sombre est défini dans le même fichier, sous `:root[data-theme='dark']`.

Les palettes des couches météo sont à part, dans `src/layers/palettes.ts`. Ce sont des échelles scientifiques, avec une variante pour les daltoniens : elles n'ont pas vocation à suivre une charte graphique.

## Limites à connaître

- **Usage non commercial.** L'API gratuite d'Open-Meteo est réservée à un usage non commercial. Pour un usage commercial, il faut prendre leur offre payante.
- **Quota.** Kornog compte le coût de chaque requête de prévision détaillée et reste sous les limites gratuites, appareil par appareil. Si une limite est atteinte, un message indique le délai d'attente. Les cartes, elles, viennent de fichiers publics et ne comptent pas dans ce quota.
- **Radar.** La couverture radar dépend des sources ouvertes : mondiale mais limitée en zoom (RainViewer), détaillée en Allemagne (DWD) et aux États-Unis (NOAA). Sur le reste de l'Europe, une estimation satellitaire des précipitations (EUMETSAT) remplace le radar.

## Licence

Code sous licence GPL-2.0, imposée par la bibliothèque de rendu `@openmeteo/weather-map-layer`, elle-même en GPL-2.0. Les données sont soumises aux licences de leurs fournisseurs ; le détail est dans le panneau « À propos » de l'application. La police Atkinson Hyperlegible Next est sous licence SIL Open Font License.
