<p align="center"><img src="public/icons/icon-192.png" width="96" height="96" alt="Kornog logo"></p>

# Kornog

[Version française](README.md)

A free, open-source animated weather map for sailing: **https://ronan-k.github.io/kornog/**

*Kornog* is Breton for the west wind: the one that brings the weather to Brittany. Kornog runs entirely in the browser, on phones and computers, with no account, no advertising and no server of our own.

> **Before you put to sea.** Kornog replaces neither the official marine forecast, nor the official nautical chart, nor the tide tables. Its depths may be wrong, and a rock or a buoy may be missing. See [Limitations and safety](#limitations-and-safety).

**Contents**: [Getting started](#getting-started) · [On the home screen](#on-the-home-screen) · [For sailing](#for-sailing) · [Offline areas](#offline-areas) · [Limitations and safety](#limitations-and-safety) · [Sources and licences](#sources-and-licences) · [For developers](#for-developers)

<p align="center">
  <img src="docs/screenshots/vent.jpg" width="230" alt="Wind map of southern Brittany, with the hourly timeline at the bottom">
  <img src="docs/screenshots/lieu.jpg" width="230" alt="Forecast for a place: current wind, sea, rain, the day in one sentence and hour by hour">
  <img src="docs/screenshots/carte.jpg" width="230" alt="Chart view: land, depths by colour and buoys at the entrance to La Trinité-sur-Mer">
</p>

*The wind, the forecast for a place, the chart view. Screenshots taken on 23 December 2026.*

The screenshots show the French interface; the app switches to English according to the browser language, or in the settings.

## Getting started

| To | Do this |
|---|---|
| see the forecast for a place | search for its name, or tap the map |
| steer for a buoy or a beacon | search for its name ("cardinal …", "buoy …"), in the search box or the route fields |
| change the time | drag the timeline at the bottom, or tap its arrows |
| change what the map shows | **Layers** on a phone, left-hand column on a computer |
| know when to go out | the **When to go?** tab of a place |
| draw a route, then follow it by GPS | **Route**, then **Navigate** |
| open a tool | **Tools** on a phone, top bar on a computer |
| compare two models on the map | **Layers** on a phone, the name of the model on a computer |
| save a place | tap the star in its forecast |
| change the units or the theme | **Tools**, then **Settings** (on a computer: **More**) |
| read these explanations again | **Tools**, then **Help** (on a computer: **More**) |

On a phone, the forecast for a place opens at the bottom of the screen. Drag the bar at the top of the panel to enlarge or shrink it. As long as it is not full screen, the timeline stays underneath: you can change the time while keeping the map and the wind at that place in view.

The arrow next to **Tools** opens the model picker and the full legend.

## On the home screen

Kornog then opens full screen, like an app, and starts without a network after a first visit.

- **iPhone**: open Kornog in Safari, tap Share, then “Add to Home Screen”.
- **Android**: open Kornog in Chrome, tap the menu, then “Add to Home screen”.

On iPhone, Safari and the home screen app do not share their data: save your favourites and offline areas in whichever one you will use at sea.

## For sailing

- **Forecast for a place.** At the top, the current wind, the sea, the rain, the day in one sentence and the next 24 hours; below, the hour-by-hour table and the graphs. If you move the timeline or tap an hour in the table, the top tile shows that hour and names its day (“Tomorrow, 15:00”). The **When to go?** tab gives the hours that stay within your limits for wind, sea and rain; the **Sea** tab, the waves, the swell, the tide with its coefficient and the tidal stream near known passages; the **Models** tab, the comparison of models, the ensembles and the sounding. Air quality, UV and pollen unfold inside **Forecast**. Days of force 7 or more are flagged.
- **Chart.** The **Chart** layer replaces the weather colours with land, sea, depths and buoys. You can add wind arrows to it. It is an aid, not an official nautical chart.
- **Route.** Place your waypoints on the map, or import a GPX file. Kornog:
  - goes round the drawn coastline and keeps clear of the rocks, wrecks and shoals known to OpenStreetMap; whatever remains too close to the track is named, leg by leg;
  - gives the time of passage, the wind you will meet and the point of sail, based on your boat's polars;
  - flags night, and foul tidal stream in known passages;
  - compares departure times over 5 days, according to your own wind and sea limits;
  - can search for an optimised route.

  The track remains indicative: it knows nothing about depths, bridges or regulated areas.

  <p align="center"><img src="docs/screenshots/itineraire.jpg" width="720" alt="Route from the roadstead of Brest to Douarnenez bay: the track goes round the Crozon peninsula, the direct path remains dotted, the passage plan flags night and the tidal stream in the Goulet"></p>
- **Navigate.** Starts from the route. Heading and distance to the next waypoint, GPS speed and course, anchoring (how much chain for the tide and the gusts, swinging circle, then alarm), logbook with GPX export. After a coastal race, “Ideal race” compares the track with your boat's best route in the wind forecast that day. Keep Kornog open and the screen on: if it is closed, it cannot sound.
- **Race.** A screen with five tabs, made to be read on deck:
  - **Start**: countdown, flags, start line and time to reach it;
  - **Course**: marks, rounding direction, saved courses;
  - **Leg**: next mark given when it is known (on the map, or by its bearing), speed against target, angle, laylines;
  - **Wind**: wind measured on both your tacks, shifts, forecast;
  - **Review**: the race replayed after the finish.

  After closing or reloading, “Resume” reopens the race under way.

  <p align="center"><img src="docs/screenshots/regate.jpg" width="230" alt="Race screen, Start tab: 5-minute countdown, start line to be recorded from the boat"></p>

## Offline areas

To sail beyond mobile coverage, “Offline areas” saves the area shown on the map.

<p align="center"><img src="docs/screenshots/hors-ligne.jpg" width="230" alt="Offline areas window: name, forecast length, model, layers and estimated download size"></p>

**What is saved:**

- the base map of the area, up to the zoom level the limits allow;
- the wind and, if you choose, the gusts and waves, over 48 h or 24 h;
- the buoys, lighthouses and hazards known to OpenStreetMap (depths are not saved);
- the forecast for the favourites and route waypoints located in the area.

**The limits:**

- base map: 3,000 tiles and 50 MB per area;
- weather: 150 MB per area;
- 12 places per area;
- 500 MB for all areas together;
- forecast of 48 h or 24 h.

Weather fields are downloaded whole: making the area smaller does not reduce their size. With the ECMWF model, the gusts come from a very heavy 9 km grid and exceed the limit: untick “Gusts” or choose AROME.

A download is always started by you: nothing is refreshed in the background. An area whose forecast has passed is kept and marked “Out of date”: it is never presented as the current forecast. Offline, every value carries its download date, and anything that was not saved is stated as such.

**Outside the saved area, with no network**, the chart view only shows what the device holds:

- a **grey** zone has no map at all: that grey is neither land nor sea;
- around a saved area, the coastline comes from a smaller-scale map: the legend says “Chart with little detail here”, and islands and rocks may be missing.

When the network returns, the map fills itself in.

## Limitations and safety

- **Not a nautical chart.** The depths come from a European grid with one point every 115 m: a rock or a sill between two points does not show. They are measured from the lowest astronomical tide, not including the height of tide. Navigate with an up-to-date official chart.
- **Not an official forecast.** Kornog shows model calculations that no one has checked, and issues no warnings. Read the official marine forecast before every trip.
- **Tides are indicative.** For times and heights, use the SHOM tide tables.
- **Reliability.** Today and tomorrow are the most dependable days. From 3 to 5 days, it is a trend. Beyond that, a general idea. Near the coast, the terrain and sea or land breezes can change the wind.
- **Rescue in France**: VHF channel 16, or 196 by phone.
- **Privacy.** Your position stays on the device. For the forecast “at my position”, only a point rounded to about 5 km is sent to Open-Meteo. For the observed wind, winds.mobi receives a point rounded to about 10 km, or the area the map shows.
- **Quota.** Open-Meteo's free tier is limited, and reserved for non-commercial use. Kornog stays within these limits, device by device; if one is reached, a message shows how long to wait. The maps do not count towards this quota.
- **Radar.** Worldwide but with little detail (RainViewer), detailed in Germany (DWD) and the United States (NOAA). Over the rest of Europe, a satellite estimate (EUMETSAT) replaces it.

## All features

- **Animated map.** The wind is drawn as particles (GPU), with a smooth transition between hours. Around 45 layers cover wind, temperature, rain and snow, cloud, thunderstorms, pressure, the sea and air quality. On top of these come altitude levels (from 925 to 200 hPa), contour lines (pressure, temperature, geopotential) and a 3D globe.
- **Models.**
  - Global: ECMWF IFS 9 km, GFS, ARPEGE, UKMO, GEM, JMA, CMA.
  - AI: ECMWF AIFS, NOAA AIGFS.
  - Regional: AROME, ICON-CH, UKV, HRRR, NBM, etc.
  - Sea: waves, swell, currents, water temperature.
  - Air: CAMS.
  - Probabilities derived from ensembles.

  Each model shows its grid, the time of its run and whether it provides the requested layer.
- **Timeline.**
  - Steps of one hour, or three hours depending on the model and lead time (the timeline says so), up to 16 days.
  - Nights are shaded for the place at the centre of the map.
  - A marker shows where an older forecast takes over.
  - It can be operated from the keyboard.
- **Point forecast** (click on the map):
  - 16-day meteogram;
  - comparison of 6 models;
  - ensembles (plumes, probabilities of exceeding a threshold);
  - Skew-T sounding;
  - sea;
  - air quality and pollen.
- **Tools**: favourites (export and import), position, route, anchor, race, offline areas; then cockpit view (large figures), distance measurement, sharing the view by link.
- **Compare two models**: the map cut in two, one model on each side.
- **Observations**: recent radar and satellite, with the coverage and age of each image.
- **Observed wind**: the nearest coastal stations (mean, gust, direction, time), set against the forecast for the same hour; on the map from zoom 8; the measured water level near a tide gauge.
- **Accessibility**:
  - keyboard navigation;
  - colours suited to colour-blind users;
  - reduced motion;
  - table of values for every graph;
  - Atkinson Hyperlegible font.
- **Offline mode**: the app starts without a network, shows the last forecasts you viewed and reads the saved areas (see [Offline areas](#offline-areas)).

What Kornog does not offer, for lack of an open source usable from a browser: webcams, live lightning, flight tracking, maps from the ICON model. ICON remains available in point forecasts and comparisons.

## Sources and licences

| Data | Source | Licence or condition |
|---|---|---|
| Model forecasts and maps | [Open-Meteo](https://open-meteo.com/), from ECMWF, NOAA, Météo-France, DWD, Met Office and other services | CC BY 4.0, free non-commercial access |
| Observed wind | [OpenWindMap](https://openwindmap.org) stations (© the contributors of the network), FFVL, airports (METAR, aviationweather.gov) and MeteoSwiss, through [winds.mobi](https://winds.mobi); Holfuy stations are left out | OpenWindMap community licence; Licence Ouverte 2.0; public domain; open data. winds.mobi forbids any paid use |
| Observed water level | [REFMAR](https://doi.org/10.17183/REFMAR#RONIM) tide gauges (Shom and partners) | Licence Ouverte 2.0 |
| Radar | [RainViewer](https://www.rainviewer.com/), DWD, NOAA, EUMETSAT | depends on the provider |
| Satellite | NASA GIBS, EUMETSAT | depends on the provider |
| Base map | [OpenFreeMap](https://openfreemap.org/), © OpenMapTiles, data from [OpenStreetMap](https://www.openstreetmap.org/copyright) | attribution |
| Buoys and lighthouses | [OpenSeaMap](https://www.openseamap.org/) | attribution |
| Buoys and hazards saved on the device, hazards along a route | [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors | ODbL |
| Speeds of the boat models | public certificates of the [ORC](https://orc.org/) (2019 to 2024); medians per model calculated by Kornog with `scripts/build-boats.py`, with no boat or owner name | source credited; not an ORC product |
| Depths | [EMODnet Bathymetry Consortium](https://emodnet.ec.europa.eu/en/bathymetry) (2024) | CC BY 4.0 |
| Tides for 26 checked French ports, and 56 more as a guide (Mediterranean, overseas) | [TICON-4](https://doi.org/10.17882/109129) harmonic constants (Hart-Davis et al., 2025); [Shom](https://doi.org/10.17183/MAREE_COURANTS_RAM) reference levels for the first 26 | CC BY 4.0; Licence Ouverte 2.0 |
| Detailed marks, on trial | [Open Waters: Seamap](https://openwaters.io/charts/seamap), [OpenStreetMap](https://www.openstreetmap.org/copyright) data | ODbL, non-commercial use of the service |
| Moon | [Almanac](https://openwaters.io/sky/) library (Open Water Software), computed on the device | MIT |
| Tidal streams in passages | [Shom](https://doi.org/10.17183/ATLASCOURANTS2D_NETCDF), 2D tidal stream atlas (2026) | Licence Ouverte 2.0 |

The code is licensed under GPL-2.0, as required by the rendering library `@openmeteo/weather-map-layer`. The Atkinson Hyperlegible Next font is under the SIL Open Font License. Full details are in the app: **Help**, then “Sources, licences and privacy”.

Author: ronan-k.

---

## For developers

Strict TypeScript, Vite and MapLibre, with no UI framework. The code for the first screen is in `src/main.ts`; everything that needs the map is loaded immediately afterwards, from `src/map-part.ts`.

### Running locally

You need Node.js 22 or later.

```bash
npm install
```

```bash
npm run dev
```

The address is shown in the terminal (by default http://localhost:5173). To choose another port:

```bash
PORT=5188 npm run dev
```

### Checking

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

- `npm run test` runs the unit tests (Vitest).
- `npm run licenses` checks that all shipped dependencies are compatible with GPL-2.0.
- `npm run build` checks the types and produces the static site in `dist/`.
- `npm run e2e` builds the site then runs the end-to-end tests (Playwright) against it, including the sailing forecast for a coastal point and an offline area near Brest (about 26 MB downloaded). They query the real services: you need a network connection and a graphics card (the launch options target macOS: `--use-angle=metal`).

The first time, Playwright asks you to install its browser:

```bash
npx playwright install chromium-headless-shell
```

### Publishing to GitHub Pages

The `dist/` folder is a complete static site with relative paths: it works at the root of a domain as well as in a subfolder (`https://<compte>.github.io/<depot>/`).

1. Build the site: `npm run build`.
2. Publish the contents of `dist/` to the branch served by GitHub Pages, for example `gh-pages`. The `.nojekyll` file is already included.
3. In the repository settings, under Pages, choose that branch as the source.

There is nothing to configure on the server side. MapLibre starts a worker: the build ships it as a separate file (`maplibre-gl-worker-*.mjs` in `dist/assets/`); this file must be published with the rest. GitHub Pages cannot send the cross-origin isolation headers (COOP and COEP); the service worker (`public/sw.js`) adds them itself. The first visit is displayed without this isolation; later visits have it. The page is never reloaded on its own.

### Changing the design system

The whole appearance goes through the variables in `src/styles/tokens.css`: colours, typography, spacing, corner radii, shadows, motion and graph series colours. The other style sheets use only these variables.

To apply another design system, simply replace the values in this file. The dark theme is defined in the same file, under `:root[data-theme='dark']`.

The weather layer palettes are kept apart, in `src/layers/palettes.ts`. They are scientific scales, with a variant for colour-blind users: they are not meant to follow a brand style guide.

### Checking offline use on iPhone

With iOS 18.4 or later, in Safari and in the home screen app:

1. In harbour, on Wi-Fi, in the app where the area will be used (an area saved in Safari is not in the home screen app): open “Offline areas”, save the visible area, check the stated size, let it finish; the screen stays on.
2. Switch to another app during the download then come back: it resumes and the counter does not restart from zero.
3. Turn on flight mode, close then reopen the app: the “Offline” badge appears, the base map and the wind are displayed, the band on the timeline matches the end time given in the list, the forecast for a favourite shows its date offline.
4. Move beyond the downloaded area: the “not downloaded” message appears and no field is drawn.
5. Delete the area: the available space shown in the window goes back up.
