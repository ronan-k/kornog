---
title: Zéphyr weather map - Plan
type: feat
date: 2026-12-19
artifact_contract: ce-unified-plan/v1
product_contract_source: ce-plan-bootstrap
execution: code
---

# Zéphyr weather map - Plan

---

## Goal Capsule

- **Objective:** Anyone with a browser can explore global and local weather forecasts on an animated map — with at least the depth Windy sells as Premium (hourly steps where the model publishes them, 15–16-day horizon, frequent runs, model comparison) plus uncertainty, transparency and accessibility Windy lacks — for free, from a static site with no server.
- **Means:** a static Vite/TypeScript single-page app that reads Open-Meteo gridded `.om` files from public S3 and Open-Meteo point APIs directly from the browser, rendered with MapLibre GL 6 and `@openmeteo/weather-map-layer` (KTD1, KTD2, KTD3).
- **Authority hierarchy:** Requirements (R) win on product behaviour; KTDs win on mechanism within their R constraints; units override neither.
- **Stop conditions:** stop and report if the `openmeteo` S3 bucket stops serving CORS/range requests, if `@openmeteo/weather-map-layer` cannot render on MapLibre 6 in a browser at all, or if any step would require a backend, a GitHub Action, a paid service, or touching GitHub.
- **Execution profile:** one local repository at `.` (local git, no remote), delivered as commits on `main`; no PR. Units land as atomic commits in dependency order.
- **Finishes and ships:** the implementing agent builds, verifies in a browser, and hands the code plus a deployment runbook to the user; the user deploys to GitHub Pages himself.

---

## Product Contract

### Summary

Zéphyr is a French-language weather map that reproduces Windy's functionality — animated wind, ~30 weather layers, altitude levels, model choice, timeline, point forecasts, soundings, radar and satellite, route weather — using only free sources the browser can call. It makes Windy's Premium features free and adds ensembles, multi-model comparison, AI models (AIFS, AIGFS), model/run transparency, shareable URL state and accessibility. The visual identity comes from swappable design tokens so the user's own design system can replace the default theme.

### Problem Frame

Windy keeps its breadth free but charges about 25 $/year for time-related depth (1 h steps, 10–15 days, 4 runs/day, longer radar loops, archives) and power tools (route planner, 10-day compare, 3D globe). The underlying model data (ECMWF, GFS, AROME…) is now open, and Open-Meteo republishes it as browser-readable gridded files, so a free equivalent no longer needs a paid backend. Windy also shows no ensembles, little model provenance and weak accessibility. (see origin: `../reports/Windy fonctions et alternative ouverte.md`, outside this repo)

### Requirements

**Map and layers**
- R1. The map shows animated wind particles over a coloured weather layer, in flat (Mercator) and 3D globe views.
- R2. The layer catalogue covers wind, gusts, temperature, dew point, humidity, precipitation (rate, accumulation, type, snow), clouds (total, low/mid/high, cloud base), CAPE, pressure (MSLP + isobars), freezing level, visibility, waves/swell/wind waves, ocean currents, sea-surface temperature, and air quality (PM2.5, PM10, O₃, NO₂, dust, AQI) — each where at least one gridded source exists.
- R3. Wind and temperature are selectable at altitude levels (surface, 100 m, 850, 700, 500, 300, 250, 200 hPa) for models that provide them.
- R4. Isolines (isobars, temperature, geopotential height) can be overlaid on any layer.
- R5. Every displayed value is labelled with its model, run time, grid resolution and valid time; switching to a time a model does not cover says so instead of showing stale data.

**Models and time**
- R6. The user picks a model among ECMWF IFS 0.25°, ECMWF IFS HRES 9 km, ECMWF AIFS, GFS, NCEP AIGFS, ARPEGE, AROME France, AROME HD, and wave/air-quality models; ICON is available in point views.
- R7. The timeline offers every step the chosen model publishes (1 h where available), up to the model's full horizon (16 days for GFS), with play/pause, step and scrub, and smooth temporal blending between steps.
- R8. The latest available run is used automatically; a newer run appearing mid-session is offered, not silently swapped.

**Point forecast**
- R9. Clicking or long-pressing the map shows the value under the cursor and opens a point panel for that location.
- R10. The point panel shows a meteogram (temperature, precipitation, wind/gusts, clouds, pressure) up to 16 days at 1 h resolution.
- R11. The point panel compares several models on the same chart.
- R12. The point panel shows ensemble plumes (median, 10–90 % band, members) and threshold probabilities (e.g. wind > 20 kt, rain > 1 mm/h) for ECMWF IFS, AIFS, GEFS and ICON ensembles.
- R13. The point panel shows a Skew-T/log-p sounding with wind barbs for a chosen time and model, skipping levels the model lacks.
- R14. The point panel shows marine (waves, swell, sea temperature, currents) and air-quality forecasts where available.

**Observation layers**
- R15. Radar shows the latest past frames as a loop (global RainViewer ≤ z7, DWD high-resolution in its coverage, US NOAA mosaic), with each source's coverage stated.
- R16. Satellite shows recent infrared/visible/GeoColor imagery as a loop (EUMETSAT MTG over Europe/Africa, NASA GIBS GOES/Himawari elsewhere).

**Tools**
- R17. Place search (geocoding) flies to the place and opens its point panel.
- R18. Favourites are unlimited, stored locally, and exportable/importable as a file.
- R19. The route planner takes a drawn or entered path and a departure time and shows wind, precipitation and temperature along it at the time each segment is reached.
- R20. The distance tool measures great-circle distance and bearing.
- R21. A split view compares two models (or two times) side by side on the map with a draggable divider.

**Experience**
- R22. The full map state (layer, level, model, time, position, zoom, projection, open panel) lives in the URL, so any view can be shared or bookmarked; invalid parameters fall back to defaults with a notice.
- R23. The UI is in French, with units switchable (°C/°F, km/h, m/s, kt, Bft, mph, hPa/inHg, mm/in, m/ft).
- R24. Colour scales include colour-blind-safe palettes; all controls are keyboard-operable with visible focus; `prefers-reduced-motion` stops particles and auto-play; text meets WCAG 2.2 AA contrast.
- R25. All colours, typography, spacing, radii and shadows come from design tokens in one file, so swapping the token file re-themes the whole app.
- R26. The app installs as a PWA and reopens offline with its shell and the last viewed data, stating that the data is stale.
- R27. An "À propos" page lists every data source with its licence and required attribution, and states the Open-Meteo free-tier non-commercial condition.
- R28. On devices without WebGL2 the app still offers search, point forecasts and charts, with a notice that the map needs WebGL2.
- R29. API failures and rate limits (HTTP 429) show a clear message with retry timing; the app spaces its own requests to stay under the free quota.

### Key Decisions

- **No backend, no GitHub Actions, no proxy; everything runs in the browser.** (session-settled: user-directed — chosen over a scheduled GitHub Action converting GRIB to tiles: user wants 100 % free, zero infrastructure.) Governs R2, R6, R15, R16.
- **Free sources only.** (session-settled: user-directed — chosen over paid tiers such as MapTiler, Windy APIs, Cloudflare R2: explicit user constraint.) Governs R6, R15, R16, R27.
- **Code delivered locally; nothing pushed to GitHub.** (session-settled: user-directed — chosen over creating a repo or PR: explicit user constraint.) Governs the Execution profile.
- **Push alerts and notifications are out of scope.** (session-settled: user-directed — chosen over notification features: user said they are not important.)
- **Own swappable design tokens; no Windy branding, look, data or APIs.** (session-settled: user-directed — chosen over copying Windy's UI or using Windy APIs/webcams: user will supply a design system; legal/ToS.) Governs R25, R27.
- **Functional parity with Windy, not an MVP.** (session-settled: user-directed — chosen over a minimal subset: user asked for the best possible product.) Governs R1–R29.

### Scope Boundaries

**Outside this product (no free browser-callable source, or excluded by the user):**
- Push alerts/notifications; accounts and cross-device sync (favourites move by file export, R18).
- Webcams (Windy-only API), lightning from Blitzortung (licence forbids embedding), flight tracker, meteoblue AI / city heatmaps (proprietary), one-year radar/satellite archives.
- Météo-France radar (needs an API key a static site would expose).

**Considered and not built:**
- ICON gridded maps: S3 holds ICON only on its native icosahedral grid without coordinates, and Open-Meteo's own support is unfinished. ICON stays in point views (R6). Revisit when `@openmeteo/weather-map-layer` ships native ICON grids.
- A Europe-wide ground-radar composite: OPERA has no WMS and needs onboarding. Revisit if OPERA or Météo-France publish a keyless CORS endpoint.
- A hand-written port of mapbox/webgl-wind as particle fallback: the `WindParticles` adapter (KTD8) keeps it cheap to add later. Build it only if the U5 smoke test shows `setParticles` failing on a target browser.
- Optimal sailing routing with boat polars: needs heavy iterative computation PredictWind runs server-side; R19 covers weather along a user-defined route.

### Deferred to Follow-Up Work

- Swapping the default tokens for the user's design system once supplied (R25 makes it a token-file change).
- EUMETSAT MTG lightning layer (`mtg_fd:li_afa`) once its WMS terms are confirmed.
- Forecast-vs-observation verification page (METAR needs a CORS-blocked source; revisit with a keyless CORS observation feed).

---

## Planning Contract

### Key Technical Decisions

- KTD1. **Licence the app GPL-2.0 and build gridded rendering on `@openmeteo/weather-map-layer` 0.3.x + `@openmeteo/file-reader`.** Every `.om` reader is GPL-2.0-only; a clean-room decoder of a format its authors call unstable would cost more than the rest of the map. GPL suits a free public app whose source lives on GitHub. Consequence: runtime dependencies must be GPL-2.0-compatible (MIT/ISC/BSD); Apache-2.0/MPL-2.0 runtime deps are excluded (meteoJS, weatherlayers-gl). Recorded as an assumption for the user (see Assumptions).
- KTD2. **Read `.om` files from raw S3 (`https://openmeteo.s3.amazonaws.com/data_spatial/<domain>/`), never from `data-spatial.open-meteo.com`.** The CDN rejects `*.github.io` referers (403); S3 serves `ACAO: *`, range requests and 206.
- KTD3. **MapLibre GL JS 6.x (ESM, WebGL2) with OpenFreeMap vector styles; globe via `projection: globe`.** weather-map-layer requires `maplibre-gl ^6.5`; v6 custom layers are globe-aware through `shaderData`/`projectTile`.
- KTD4. **Resolve each model run once in app state** (`latest.json`, plus the latest complete 00Z/12Z run's `meta.json` for horizons beyond 144 h) **and emit an ordered list of `{validTime, runReferenceTime}` pairs**, newest run wins where runs overlap. URL building, R5 run labels and R8 new-run offers all read the run from the pair; temporal blending never crosses a run boundary and the timeline marks the seam. Avoids the 0.5–1 s per-request latest.json resolution.
- KTD5. **A model catalogue module is the single source of truth for capabilities**: per model its domain id, grid, region bbox, variables, levels, valid times, point-API id and ensemble id. Point-API runs come from `https://api.open-meteo.com/data/<api-model>/static/meta.json` (`last_run_initialisation_time`, CORS `*`), because forecast responses carry no run time; map runs come from KTD4. Layers, timeline, picker and transparency labels (R5) all read it; nothing hard-codes model facts elsewhere. Its static part ships as data; valid times come from KTD4 at runtime.
- KTD6. **Point data from Open-Meteo point APIs (forecast, ensemble, marine, air-quality, geocoding, elevation) called directly from the browser through one client** that budgets by **weighted cost, not request count**: it estimates each request's cost (locations × variables × models × days, calibrated against the exposed `X-RateLimit-Cost`), reconciles with `X-RateLimit-Remaining/Reset`, keeps a localStorage ledger for conservative hourly (≤ 4 000) and daily (≤ 8 000) ceilings, queues requests whose estimate exceeds the remaining budget, retries after `retry-after`, caches responses in IndexedDB keyed by request and run, and surfaces 429s (R29). Each visitor has their own per-IP quota.
- KTD7. **Charts with uPlot (MIT); Skew-T drawn in-house on SVG with `d3-scale`/`d3-shape` (ISC).** No maintained GPL-compatible Skew-T library exists; the thermodynamics (LCL, dry/moist adiabats, mixing ratio) are pure functions we unit-test.
- KTD8. **Wind particles use `WeatherGpuLayer.setParticles` from weather-map-layer behind a `WindParticles` adapter**. The adapter keeps R1 independent of one experimental API; a webgl-wind port stays considered-and-not-built (Scope Boundaries).
- KTD9. **Radar and satellite as raster tile/WMS sources swapped per frame** (preloaded frames toggled by `raster-opacity`): RainViewer (global, ≤ z7, past 2 h), DWD `dwd:Niederschlagsradar` (incl. +2 h nowcast), NOAA nowCOAST, EUMETSAT View WMS (`mtg_fd:*`), NASA GIBS WMTS (`GOES-*`, `Himawari_*`). Coverage polygons drive which source is offered for the current view. Frame lists always come from each source's advertised availability (RainViewer manifest, GIBS WMTS time dimension, WMS GetCapabilities `TIME`), never from the clock; EUMETSAT `mtg_fd:h40b` blended precipitation is the Europe-wide precipitation proxy where no ground radar exists.
- KTD10. **URL state is our own `URLSearchParams` codec over a typed, validated state store**, not MapLibre's `hash` option (changed in v6). Unknown or invalid params fall back per field (R22).
- KTD11. **Design tokens as CSS custom properties in `src/styles/tokens.css`** (colour, type, spacing, radius, shadow, motion), consumed by components and by the colour-scale UI chrome; weather colour scales live separately in `src/layers/palettes.ts` because they encode data, not brand.
- KTD12. **One service worker (vite-plugin-pwa / Workbox) that also injects COOP/COEP `credentialless`** (coi-serviceworker logic) so weather-map-layer can use `SharedArrayBuffer`; `.om` blocks are cached by file-reader's `BrowserBlockCache`, never precached by Workbox. If isolation fails the layer still works with copies.
- KTD13. **Vanilla TypeScript with small reactive store and web-standard components, no UI framework.** The app is a map with panels; a framework adds weight without solving a problem here, and keeps the bundle lean for mobile.
- KTD14. **Deployment target is a static `dist/` with `base: './'` and `.nojekyll`**, deployable by "Deploy from a branch"; no workflow file is added (Key Decision: no Actions).

### High-Level Technical Design

```mermaid
flowchart LR
  subgraph Browser
    URL[URL state codec] <--> Store[(App state store)]
    Store --> MapView[MapLibre 6 map + globe]
    Store --> Timeline
    Store --> Panels[Point panel / tools]
    Catalogue[Model catalogue] --> Store
    RunResolver[Run resolver] --> Catalogue
    MapView --> WML[weather-map-layer: colour layers, isolines, particles]
    MapView --> Obs[Radar & satellite raster sources]
    Panels --> PointClient[Open-Meteo point client + budget + IndexedDB cache]
    WML --> Worker[file-reader WASM worker + BrowserBlockCache]
    SW[Service worker: PWA shell + COOP/COEP]
  end
  RunResolver -->|latest.json / meta.json| S3[(openmeteo S3 .om)]
  Worker -->|HTTP range| S3
  PointClient --> OM[Open-Meteo APIs]
  Obs --> Tiles[(RainViewer / DWD / NOAA / EUMETSAT / GIBS)]
  MapView --> OFM[(OpenFreeMap tiles)]
```

State the map honours for any layer/model/time combination:

```mermaid
stateDiagram-v2
  [*] --> Resolving: model or layer chosen
  Resolving --> Ready: run + variable available
  Resolving --> Unavailable: variable/level/region/time not covered
  Ready --> Loading: time or viewport changes
  Loading --> Ready
  Loading --> Error: network / 4xx / 5xx
  Error --> Loading: retry
  Ready --> NewRunOffered: newer latest.json
  NewRunOffered --> Resolving: user accepts
```

### Output Structure

```
zephyr/
  index.html
  LICENSE                      # GPL-2.0
  README.md                    # run, build, deploy runbook (FR)
  vite.config.ts
  public/ (.nojekyll, icons, manifest assets)
  src/
    main.ts
    state/        store.ts, url.ts
    data/         catalogue.ts, runs.ts, point-client.ts, cache.ts, units.ts
    map/          map.ts, basemap.ts, globe.ts, picker.ts
    layers/       registry.ts, palettes.ts, weather-layer.ts, particles.ts, isolines.ts, observations.ts
    timeline/     timeline.ts
    panels/       point-panel.ts, meteogram.ts, compare.ts, ensemble.ts, skewt/, marine.ts, air.ts
    tools/        search.ts, favourites.ts, route.ts, measure.ts, split-view.ts
    ui/           shell.ts, menu.ts, legend.ts, settings.ts, about.ts, notices.ts, i18n/fr.ts
    styles/       tokens.css, base.css, components.css
    sw/           service-worker.ts
  tests/          unit (Vitest) mirrors src/; e2e/ (Playwright)
```

### Assumptions

- GPL-2.0 is acceptable for the user's project (KTD1). If not, gridded maps need a clean-room `.om` decoder — a large separate effort.
- The default theme is a neutral, high-contrast token set; the user's design system replaces it later (Deferred).
- Map steps follow each model's published valid times; the "1 h feel" between coarser steps comes from temporal blending, not invented data (R7).
- Air-quality maps use CAMS domains on S3 (`cams_global`, `cams_europe`); pollen is point-only if absent from S3 files.

### Risks & Dependencies

| Risk | Mitigation |
|---|---|
| `@openmeteo/weather-map-layer` 0.3.x is pre-1.0 and its GPU layer experimental | Pin exact version; wrap behind `layers/weather-layer.ts` and `layers/particles.ts` adapters (KTD8); smoke-test in browser per unit |
| S3 layout or `latest.json` schema changes | Run resolver validates schema and degrades to "données indisponibles" (R5) |
| Open-Meteo free tier non-commercial and per-IP limits | Budgeted client (KTD6), About page notice (R27) |
| Large `.om` reads on mobile | Viewport-windowed reads, ±2-step prefetch, abort on scrub, block cache |
| No France ground radar | State coverage per source (R15); EUMETSAT blended precipitation as Europe proxy |
| RainViewer free tier may shrink further | Isolated source; app works without it |
| Open-Meteo quota enforced per application, or shared by many users behind one IP (CGNAT, offices) | Cost budget (KTD6) and clear 429 messaging (R29); if aggregate limits appear, point features degrade gracefully while maps (S3, not quota-counted) keep working |
| Browsers without COEP `credentialless` (older Safari) are not cross-origin isolated, so the layer copies data per tile | Accepted degradation; measure in U14 mobile checks; `require-corp` is the fallback since all tile hosts send `ACAO: *` |

---

## Implementation Units

| U-ID | Title | Key files | Depends on |
|---|---|---|---|
| U1 | Scaffold, tokens, i18n, tooling | `package.json`, `vite.config.ts`, `src/styles/tokens.css`, `src/ui/i18n/fr.ts` | — |
| U2 | State store and URL codec | `src/state/*` | U1, U3 |
| U3 | Model catalogue, run resolver, point client | `src/data/*` | U1 |
| U4 | Map shell, basemap, globe, picker | `src/map/*` | U2 |
| U5 | Gridded weather layers, isolines, particles | `src/layers/*` | U3, U4 |
| U6 | Timeline and playback | `src/timeline/*` | U3, U5 |
| U7 | Point panel: meteogram, compare, ensembles | `src/panels/*` | U3, U4 |
| U8 | Skew-T sounding | `src/panels/skewt/*` | U7 |
| U9 | Radar and satellite | `src/layers/observations.ts` | U4, U6 |
| U10 | Search, favourites, measure, route | `src/tools/*` | U4, U7 |
| U11 | Split-view comparison | `src/tools/split-view.ts` | U5, U6 |
| U12 | Shell UI, menu, legend, settings, about, notices | `src/ui/*` | U2, U5 |
| U13 | PWA, offline, isolation, deployment build | `src/sw/*`, `README.md` | U5, U7, U12 |
| U14 | Accessibility and end-to-end verification | `tests/e2e/*` | all |

### U1. Scaffold, tokens, i18n, tooling

**Goal:** a building, testable Vite/TypeScript app with design tokens, French strings and licence in place.
**Requirements:** R23, R25, R27 (licence), KTD1, KTD11, KTD13, KTD14.
**Dependencies:** none.
**Files:** `package.json`, `tsconfig.json`, `vite.config.ts`, `index.html`, `LICENSE`, `public/.nojekyll`, `src/main.ts`, `src/styles/tokens.css`, `src/styles/base.css`, `src/ui/i18n/fr.ts`, `tests/unit/i18n.test.ts`.
**Approach:**
1. Vite 8 + TypeScript strict, Vitest, Playwright (dev only), `base: './'`.
2. Pin runtime deps: `maplibre-gl` 6.x, `@openmeteo/weather-map-layer` 0.3.4, `@openmeteo/file-reader`, `uplot`, `d3-scale`, `d3-shape`, `idb` (ISC).
3. Tokens as CSS custom properties with a light and dark set; a `t()` lookup over `fr.ts`.
**Test scenarios:**
- Every key used by `t()` exists in `fr.ts`; a missing key returns the key and logs once.
- Licence check: a script lists runtime dependency licences and fails on Apache-2.0/MPL-2.0/GPL-3.0-only.
- An SPDX OR-expression passes when one alternative is GPL-2.0-compatible (`@maplibre/mlt` `MIT OR Apache-2.0`); an empty npm licence field is resolved from the package's LICENSE file (weather-map-layer).
**Verification:** `npm run build` produces `dist/` that opens from a static server with an empty map container and French title.

### U2. State store and URL codec

**Goal:** one typed state object for the whole app, mirrored to and from the URL.
**Requirements:** R22, KTD10.
**Dependencies:** U1, U3.
**Files:** `src/state/store.ts`, `src/state/url.ts`, `tests/unit/url.test.ts`, `tests/unit/store.test.ts`.
**Approach:** state fields = layer, level, model, time (ISO), lat/lon/zoom/bearing/pitch, projection, panel (point lat/lon + tab), split (model B or time B), overlays (isolines, particles), palette. Codec writes with `history.replaceState`, debounced; parses each field independently with defaults.
**Test scenarios:**
- Round-trip: encode then decode any valid state returns the same state.
- `?layer=foo&zoom=99&lat=200` yields default layer, clamped zoom, default centre, plus a notice list naming the three fixed fields.
- Time outside the selected model's horizon decodes to the nearest valid time once U3 supplies times (integration via store).
- Subscribers are notified once per batched change.
**Verification:** pasting a shared URL into a fresh tab restores the same view.

### U3. Model catalogue, run resolver, point client

**Goal:** know what each model offers now, and fetch point data within quota.
**Requirements:** R5, R6, R8, R29, KTD4, KTD5, KTD6.
**Dependencies:** U1.
**Files:** `src/data/catalogue.ts`, `src/data/runs.ts`, `src/data/point-client.ts`, `src/data/cache.ts`, `src/data/units.ts`, `tests/unit/catalogue.test.ts`, `tests/unit/runs.test.ts`, `tests/unit/point-client.test.ts`, `tests/unit/units.test.ts`.
**Approach:**
1. Catalogue: static entries for the R6 models (domain, label FR, resolution, bbox, variable map Zéphyr-layer → `.om` variable / API variable, pressure levels, point-API id, ensemble id, missing levels such as ECMWF 975/950/900/800 hPa).
2. Runs: fetch `latest.json` per domain; for IFS/AIFS also the latest complete 00Z/12Z `meta.json`; merge into `{validTime, runReferenceTime}` pairs (KTD4); fetch point-API run times (KTD5); poll every 10 min while visible; emit `newRunAvailable` per underlying run.
3. Point client: request builder per API, cost-weighted budget (KTD6), retry-after, IndexedDB cache keyed by URL + run, typed errors (`RateLimited`, `Network`, `Upstream`).
4. Units: conversion functions for every R23 unit.
**Test scenarios:**
- `latest.json` fixture for `ecmwf_ifs025` yields valid times 3 h to 144 h; adding a complete 00Z run extends to 360 h with 6 h steps.
- A merged IFS timeline reports run 06Z for +144 h and run 00Z for +150 h, and the +150 h `.om` URL uses the 00Z path.
- A 100-location request consumes 100 budget units; a queued request waits when its estimated cost exceeds the remaining budget.
- Malformed `latest.json` marks the model unavailable instead of throwing.
- Catalogue lookup of temperature at 975 hPa for ECMWF returns "unavailable"; for GFS returns the variable name.
- Point client: a 429 response with `retry-after: 30` rejects with `RateLimited(30)` and blocks queued calls for 30 s.
- Two identical requests in flight share one fetch; a cached response is returned without network.
- Unit conversions: 10 m/s → 36 km/h, 19.4 kt, 5 Bft; 1013.25 hPa → 29.92 inHg.
**Verification:** in a browser console, the resolver lists current runs for every R6 gridded model with valid-time counts.

### U4. Map shell, basemap, globe, picker

**Goal:** an interactive map with basemap, globe toggle, terrain and a value picker.
**Requirements:** R1 (views), R9, R28, KTD3.
**Dependencies:** U2.
**Files:** `src/map/map.ts`, `src/map/basemap.ts`, `src/map/globe.ts`, `src/map/picker.ts`, `tests/unit/picker.test.ts`, `tests/e2e/map.spec.ts`.
**Approach:** OpenFreeMap style trimmed to labels/boundaries/roads above the weather layers (weather beneath labels), dark and light variants following tokens; WebGL2 check before map creation, otherwise list-only mode (R28); picker samples the active field from the layer adapter and shows value + unit + model; long-press on touch.
**Test scenarios:**
- Without WebGL2 (stubbed), the app shows search and the no-map notice instead of an error.
- Picker formats 12.34 m/s as "44 km/h" with user units and names the model.
- Toggling projection updates state and URL; camera stays on the same centre.
**Verification:** map pans/zooms in mercator and globe; labels stay readable above a colour layer.

### U5. Gridded weather layers, isolines, particles

**Goal:** the core Windy-like map: coloured layers for every R2 variable, levels, isolines and wind particles.
**Requirements:** R1, R2, R3, R4, R5, R24 (palettes), KTD1, KTD2, KTD8.
**Dependencies:** U3, U4.
**Files:** `src/layers/registry.ts`, `src/layers/palettes.ts`, `src/layers/weather-layer.ts`, `src/layers/particles.ts`, `src/layers/isolines.ts`, `tests/unit/registry.test.ts`, `tests/unit/palettes.test.ts`, `tests/e2e/layers.spec.ts`.
**Approach:**
1. Registry: each Zéphyr layer has id, FR label, category, unit kind, palette, derivation (wind speed from u/v, etc.), and per-model availability from the catalogue.
2. Colour layers render through `WeatherGpuLayer` (temporal blending for R7) behind the `weather-layer.ts` adapter, with concrete URLs from U3; if the GPU layer fails on the device the adapter falls back to the `om://` raster protocol, stepping without blending, with a notice. Isolines use the `om://` vector contour source.
3. Palettes: a default set plus colour-blind-safe alternatives (viridis/cividis-style), legend data exported for U12.
4. Particles through the `WindParticles` adapter (KTD8), disabled under reduced motion.
5. Map states follow the interaction-state table in U12.
**Execution note:** smoke-test the weather-map-layer integration in a real browser before building the registry on top of it.
**Test scenarios:**
- For every registry layer, at least one catalogue model provides it; layers with none are not listed.
- Selecting AROME HD for a view outside its bbox marks the layer unavailable for that region and offers the seamless fallback.
- Palette lookup is monotonic and every colour-blind palette passes a simulated deuteranopia distinctness check between adjacent legend stops.
- Wind speed derived from u=3, v=4 is 5 m/s with direction 217° (from).
- E2E: wind layer renders non-empty pixels over Europe for GFS at the first valid time.
**Verification:** all R2 layers render for at least one model; switching level changes the field; particles animate on globe and mercator.

### U6. Timeline and playback

**Goal:** scrub, step and play through every valid time of the chosen model.
**Requirements:** R7, R8, R5, R24 (keyboard, reduced motion).
**Dependencies:** U3, U5.
**Files:** `src/timeline/timeline.ts`, `tests/unit/timeline.test.ts`.
**Approach:** ticks from merged valid times with day labels in local time and a visible marker at run seams (KTD4); keyboard ←/→ step, Shift for 1 day, Space play; prefetch next steps; changing model snaps to nearest valid time. New-run banner (R8) sits in the notice area above the timeline; "Mettre à jour" switches to the new run and keeps the same valid time (or the nearest), "Ignorer" hides it until the next run.
**Test scenarios:**
- Steps 3 h then 6 h produce correctly spaced ticks and "→" lands on the next valid time, not +1 h.
- Switching from GFS at +300 h to AROME snaps to AROME's last time and shows the out-of-horizon notice.
- Play is off by default under reduced motion.
**Verification:** playing a 16-day GFS sequence animates without stalling on a mid-range laptop.

### U7. Point panel: meteogram, compare, ensembles

**Goal:** the detailed forecast for a place.
**Requirements:** R9, R10, R11, R12, R14, R5, KTD6, KTD7.
**Dependencies:** U3, U4.
**Files:** `src/panels/point-panel.ts`, `src/panels/meteogram.ts`, `src/panels/compare.ts`, `src/panels/ensemble.ts`, `tests/unit/ensemble.test.ts`, `tests/unit/meteogram.test.ts`.
**Approach:** tabs (Prévision, Modèles, Ensembles, Sondage, Mer, Air); meteogram from forecast API at 1 h × 16 d; compare overlays up to 6 models labelled with their run time from KTD5; ensemble statistics computed client-side from members (median, p10/p90, probability above user threshold); lazy-load each tab to save quota; Mer and Air tabs from the marine and air-quality APIs; tab states follow U12's interaction-state table (e.g. "Pas de données marines pour ce point" inland).
**Test scenarios:**
- Ensemble stats from a 51-member fixture give expected median and p10/p90 at three time steps.
- Probability of wind > 20 kt equals the share of members above 10.29 m/s.
- A model returning nulls after its horizon draws its line only where data exists.
- Opening the Ensembles tab triggers one ensemble request; reopening uses cache.
- An inland point shows the empty state in the Mer tab without an error.
**Verification:** clicking Paris opens a panel whose meteogram, compare and plume charts load and match API values.

### U8. Skew-T sounding

**Goal:** an accurate Skew-T/log-p diagram for a point, time and model.
**Requirements:** R13, KTD7.
**Dependencies:** U7.
**Files:** `src/panels/skewt/thermo.ts`, `src/panels/skewt/skewt.ts`, `tests/unit/thermo.test.ts`.
**Approach:** thermodynamic pure functions (saturation vapour pressure, mixing ratio, LCL, dry and moist adiabats via RK4), SVG drawing with log-p axis, skewed isotherms, T/Td traces, wind barbs, parcel path, CAPE/CIN, LCL and freezing level annotations; skip null levels.
**Test scenarios:**
- Saturation vapour pressure at 20 °C ≈ 23.4 hPa (±0.2).
- LCL for T=25 °C, Td=15 °C at 1000 hPa ≈ 870 hPa (±10).
- Moist adiabat from 20 °C at 1000 hPa reaches ≈ −22 °C at 500 hPa (±2).
- ECMWF fixture with nulls at 975/950/900/800 hPa draws a continuous trace through remaining levels.
**Verification:** sounding for a convective day shows positive CAPE shading consistent with API CAPE.

### U9. Radar and satellite

**Goal:** recent radar and satellite loops with honest coverage.
**Requirements:** R15, R16, KTD9.
**Dependencies:** U4, U6.
**Files:** `src/layers/observations.ts`, `tests/unit/observations.test.ts`.
**Approach:** sources with coverage bbox, frame list builder from each source's advertised times (KTD9), frame age shown, frame preloading, loop control sharing the timeline UI in "observations" mode; zoom cap per source; attribution per source.
**Test scenarios:**
- View centred on Lyon offers RainViewer (z≤7) and EUMETSAT; view on Berlin also offers DWD.
- RainViewer manifest fixture builds tile URLs with colour scheme and caps zoom at 7.
- WMS URL template contains `bbox={bbox-epsg-3857}` and the selected ISO time.
- A GIBS capabilities fixture whose latest time is 3 h old produces a loop ending at that time, with its age shown.
**Verification:** radar loop over Germany and satellite loop over Europe animate in the browser.

### U10. Search, favourites, measure, route

**Goal:** the user tools.
**Requirements:** R17, R18, R19, R20.
**Dependencies:** U4, U7.
**Files:** `src/tools/search.ts`, `src/tools/favourites.ts`, `src/tools/measure.ts`, `src/tools/route.ts`, `tests/unit/route.test.ts`, `tests/unit/measure.test.ts`, `tests/unit/favourites.test.ts`.
**Approach:** tool mode: one active tool at a time, an explicit "Terminer" control and Escape to leave, and map clicks do not open the point panel while a tool is active; waypoints added by click/tap, moved by drag, deleted by a per-point button (touch-friendly); hovering the route chart highlights the map position. Geocoding search with keyboard navigation; favourites in localStorage with JSON export/import; measure with haversine distance and initial bearing; route: draw/enter waypoints, mode (walk, bike, car, boat, plane) with speed, sample points every N km capped at 100 samples per route (cap stated in the UI), compute ETA per sample, one multi-location forecast request per chunk, chart wind/precip/temp along distance.
**Test scenarios:**
- Paris→Lyon great-circle distance ≈ 392 km (±2), bearing ≈ 157°.
- Route of 100 km at 50 km/h departing 10:00 assigns 11:00 to the 50 km sample and picks that hour's values.
- A 1 200 km route is sampled to at most 100 points and its estimated cost is reserved in the budget before sending.
- Importing a malformed favourites file is rejected with a message and leaves existing favourites intact.
**Verification:** a drawn route over the Alps shows its weather profile; favourites survive reload.

### U11. Split-view comparison

**Goal:** two models or two times side by side.
**Requirements:** R21.
**Dependencies:** U5, U6.
**Files:** `src/tools/split-view.ts`, `tests/e2e/split.spec.ts`.
**Approach:** two synchronised maps (camera sync) with a draggable divider and keyboard-adjustable position; each side keeps its own model/time; URL state carries side B. Below 768 px wide the two maps stack top/bottom. Two maps rather than one clipped layer: clipping a `WeatherGpuLayer` custom layer by a divider is unverified.
**Test scenarios:**
- Panning side A moves side B identically.
- Divider moves with arrow keys in 5 % steps.
**Verification:** ECMWF vs GFS wind side by side update together while scrubbing.

### U12. Shell UI, menu, legend, settings, about, notices

**Goal:** the visible product: layout, layer menu, legend, settings, About and notices.
**Requirements:** R5, R23, R24, R25, R27, R29.
**Dependencies:** U2, U5.
**Files:** `src/ui/shell.ts`, `src/ui/menu.ts`, `src/ui/legend.ts`, `src/ui/settings.ts`, `src/ui/about.ts`, `src/ui/notices.ts`, `src/styles/components.css`, `tests/unit/legend.test.ts`.
**Approach:**
- Screen regions (desktop): top-left search + favourites; left rail of layer categories opening the layer drawer; top-right model chip (name, resolution, run of the current step, R5) and tools menu; bottom timeline full width with the legend directly above it on the right; point panel as a right-side sheet; notices stacked above the timeline. Mobile: search on top, layer and tools behind one bottom bar, point panel as a bottom sheet that collapses the legend and shrinks the timeline; z-order notices > sheets > controls > map.
- Chrome hierarchy: translucent, low-elevation controls over the map; one emphasised control per context (timeline play); data colours reserved for weather layers. Touch targets ≥ 44 px (token).
- Interaction-state table, one owner for map and panel states: map layer Resolving (skeleton shimmer on the legend, chip shows "Chargement…"), Loading (thin progress bar on the timeline), Unavailable (legend greyed, notice naming what is missing and the nearest available model/time), Error (notice with Réessayer), NewRunOffered (banner per U6); each point-panel tab has loading (skeleton chart), empty-for-location (message), error/429 (message + countdown + Réessayer), partial horizon (chart stops, label "fin des données du modèle").
- Accessibility: keyboard pan (arrows), zoom (+/−), picker at map centre (Enter), documented shortcuts in Settings; an ARIA live region announces layer/model/time changes; every chart has a text summary and a data-table toggle.
- Layout responsive (desktop rail + drawer, mobile bottom sheet); layer menu by category with search; model chip showing name, resolution, run time (R5); legend clickable to change units; settings (units, palette, particles, theme, reduced motion override); About with sources/licences/attributions and Open-Meteo non-commercial note; notice centre for errors, rate limits and new runs. All styling via tokens only.
**Test scenarios:**
- Legend for temperature in °F shows converted stop labels.
- A `RateLimited(30)` error shows a French message with a 30 s countdown.
- No component stylesheet contains a raw colour literal (lint test over `src/styles/components.css`).
- Changing the time step updates the live region text to the new date and model.
- The meteogram data-table toggle exposes the same values as the chart.
**Verification:** every control reachable and operable with keyboard alone; About lists every source used by the code.

### U13. PWA, offline, isolation, deployment build

**Goal:** installable, offline-capable, cross-origin-isolated static build with a runbook.
**Requirements:** R26, KTD12, KTD14.
**Dependencies:** U5, U12.
**Files:** `src/sw/service-worker.ts`, `vite.config.ts`, `public/manifest.webmanifest`, `README.md`, `tests/e2e/offline.spec.ts`.
**Approach:** Workbox precaches the shell; runtime caching for API responses (network-first, stale fallback with stale notice), S3 `latest.json` and `<run>/meta.json` (network-first, stale fallback, so the resolver reports "stale" not "unavailable"), basemap tiles (stale-while-revalidate, bounded); `.om` blocks of the last viewed layer persist through file-reader's Cache-API `BrowserBlockCache`; the SW adds COOP `same-origin` + COEP `credentialless` to navigation responses; README in French: run, build, test, deploy to GitHub Pages from a branch, swap design tokens.
**Test scenarios:**
- Offline reload (Playwright context offline) shows shell, the last viewed map layer and time, and the last point forecast, with a stale notice.
- `crossOriginIsolated` is true after first reload in a supporting browser.
**Verification:** `dist/` served statically installs as a PWA and passes the offline scenario.

### U14. Accessibility and end-to-end verification

**Goal:** prove the product end to end and meet R24.
**Requirements:** R22, R24, R28, R29.
**Dependencies:** all units.
**Files:** `tests/e2e/a11y.spec.ts`, `tests/e2e/journeys.spec.ts`.
**Approach:** Playwright journeys against the built app with live sources (and route-mocked failure cases); axe-core (MPL is dev-only, acceptable) for automated WCAG checks.
**Test scenarios:**
- Journey: open app → choose Rafales → ECMWF → scrub +48 h → click map → Ensembles tab → share URL → reopen URL shows same view.
- Mocked 429 on forecast API shows the rate-limit notice and no unhandled errors.
- Axe reports no serious/critical violations on shell, menu, point panel, settings, About.
**Verification:** all journeys pass on Chromium; screenshots captured for the hand-off.

---

## Verification Contract

- `npm run test` (Vitest) passes all unit tests.
- `npm run build` succeeds with no TypeScript errors; `npm run licenses` reports only GPL-2.0-compatible runtime licences.
- `npm run e2e` (Playwright, Chromium) passes U4/U5/U11/U13/U14 specs against `npm run preview`.
- Manual browser check of the main journey with screenshots in mercator and globe, desktop and mobile viewport.

## Definition of Done

- R1–R29 each demonstrably met, or recorded in the hand-off with the reason it could not be.
- All verification commands pass; no console errors on the main journey.
- No dead-end or experimental code left from abandoned approaches.
- README runbook (FR) explains run, build, deploy to GitHub Pages without Actions, and token swap.
- Nothing pushed to any remote.

## Appendix

### Sources & Research

- Research report and notes: `../reports/Windy fonctions et alternative ouverte.md`, `../research_notes/Windy fonctions et alternative ouverte/`.
- S3 bucket listing and schema: https://openmeteo.s3.amazonaws.com/?list-type=2&delimiter=/&prefix=data_spatial/ ; https://github.com/open-meteo/open-data
- weather-map-layer (GPL-2.0): https://github.com/open-meteo/weather-map-layer ; file-reader: https://github.com/open-meteo/typescript-omfiles
- Open-Meteo terms and API docs: https://open-meteo.com/en/terms ; https://open-meteo.com/en/docs
- MapLibre v5→v6 migration guide: https://github.com/maplibre/maplibre-gl-js/blob/main/docs/guides/v5-to-v6-migration-guide.md
- OpenFreeMap: https://openfreemap.org/quick_start/
- webgl-wind (ISC): https://github.com/mapbox/webgl-wind
- NASA GIBS capabilities, EUMETSAT View WMS, DWD GeoServer WMS, RainViewer API, NOAA nowCOAST (URLs in the research notes).
