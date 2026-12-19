# Zéphyr

Carte météo animée, libre et gratuite, qui fonctionne entièrement dans le navigateur. Elle n'a ni serveur, ni compte, ni clé d'API, ni GitHub Action. Toutes les données viennent directement de sources ouvertes :

- **Open-Meteo** : cartes des modèles et prévisions détaillées.
- **RainViewer, DWD, NOAA, EUMETSAT** : radar.
- **NASA GIBS, EUMETSAT** : satellite.
- **OpenFreeMap** : fond de carte.

## Ce que fait Zéphyr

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
- **Mode hors ligne** : l'application démarre sans réseau et affiche les dernières prévisions consultées.

Ce que Zéphyr ne propose pas, faute de source ouverte utilisable depuis un navigateur : webcams, foudre en direct, suivi des avions, cartes du modèle ICON. ICON reste disponible en prévision d'un point et en comparaison.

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
- `npm run e2e` lance les tests de bout en bout (Playwright) sur le site construit. Ils interrogent les vrais services : il faut du réseau.

La première fois, Playwright demande d'installer son navigateur :

```bash
npx playwright install chromium-headless-shell
```

## Publier sur GitHub Pages

Le dossier `dist/` est un site statique complet, aux chemins relatifs : il fonctionne à la racine d'un domaine comme dans un sous-dossier (`https://<compte>.github.io/<depot>/`).

1. Construire le site : `npm run build`.
2. Publier le contenu de `dist/` sur la branche servie par GitHub Pages, par exemple `gh-pages`. Le fichier `.nojekyll` est déjà inclus.
3. Dans les réglages du dépôt, rubrique Pages, choisir cette branche comme source.

Il n'y a rien à configurer côté serveur. GitHub Pages ne peut pas envoyer les en-têtes d'isolation inter-origines (COOP et COEP) ; le service worker (`public/sw.js`) les ajoute lui-même. La première visite recharge donc la page une fois.

## Changer de design system

Toute l'apparence passe par les variables de `src/styles/tokens.css` : couleurs, typographie, espacements, rayons, ombres, mouvements et couleurs des séries de graphiques. Les autres feuilles de style n'utilisent que ces variables.

Pour appliquer un autre design system, il suffit de remplacer les valeurs de ce fichier. Le thème sombre est défini dans le même fichier, sous `:root[data-theme='dark']`.

Les palettes des couches météo sont à part, dans `src/layers/palettes.ts`. Ce sont des échelles scientifiques, avec une variante pour les daltoniens : elles n'ont pas vocation à suivre une charte graphique.

## Limites à connaître

- **Usage non commercial.** L'API gratuite d'Open-Meteo est réservée à un usage non commercial. Pour un usage commercial, il faut prendre leur offre payante.
- **Quota.** Zéphyr compte le coût de chaque requête de prévision détaillée et reste sous les limites gratuites, appareil par appareil. Si une limite est atteinte, un message indique le délai d'attente. Les cartes, elles, viennent de fichiers publics et ne comptent pas dans ce quota.
- **Radar.** La couverture radar dépend des sources ouvertes : mondiale mais limitée en zoom (RainViewer), détaillée en Allemagne (DWD) et aux États-Unis (NOAA). Sur le reste de l'Europe, une estimation satellitaire des précipitations (EUMETSAT) remplace le radar.

## Licence

Code sous licence GPL-2.0, imposée par la bibliothèque de rendu `@openmeteo/weather-map-layer`, elle-même en GPL-2.0. Les données sont soumises aux licences de leurs fournisseurs ; le détail est dans le panneau « À propos » de l'application. La police Atkinson Hyperlegible Next est sous licence SIL Open Font License.
