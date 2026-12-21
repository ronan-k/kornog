---
title: Offline regions at sea - Plan
type: feat
date: 2026-12-21
artifact_contract: ce-unified-plan/v1
product_contract_source: ce-plan-bootstrap
execution: code
---

# Offline regions at sea - Plan

---

## Goal Capsule

- **Objective:** A sailor who saved a region in port can, with no network at sea, open Kornog on an iPhone and read the basemap, the wind, gust and wave fields for the next 48 h and the point forecasts of saved places in that region, and always sees how old that data is.
- **Means:** a user-started foreground download of the region into one Cache API cache per region, read back by the service worker for basemap requests and by in-page caches for weather blocks, run indexes and point forecasts (KTD1, KTD2, KTD3).
- **Authority hierarchy:** Requirements (R) win on product behaviour. KTDs win on mechanism within their R constraints. Units override neither.
- **Stop conditions:** stop and report if the weather reader turns out to read `.om` blocks through a cache instance the page cannot replace (KTD3 assumption), if the service worker cannot answer the `.om` `HEAD` request for a page fetch (KTD4), or if any step would need a backend, a paid service, a GitHub Action or a new runtime dependency.
- **Execution profile:** one local repository, atomic commits on `main` in dependency order, each green on `tsc`, Vitest and, from U10, Playwright. No pull request is part of this plan.
- **Finishes and ships:** the implementer builds and verifies in desktop browsers and hands over the iPhone checklist in the Verification Contract. The owner runs that checklist on a device and deploys.

---

## Product Contract

### Summary

Kornog gains « Zones hors ligne »: the user saves the visible map area as a named region, sees the size before downloading, follows progress, and can cancel, resume, update or delete it. Offline, a « Hors ligne » badge appears, the basemap and the downloaded weather steps are served from the region, and anything not downloaded says so instead of failing or showing an older value.

### Problem Frame

Coastal passages lose mobile coverage a few miles offshore. Today Kornog restarts offline with its shell only. The run index (`latest.json`) is fetched with `cache: 'no-cache'` in `src/data/runs.ts`, so the map ends in a network error. The weather block cache in `src/layers/block-cache.ts` evicts oldest blocks first inside a 400 MB budget, so nothing a sailor viewed in port is guaranteed to survive. The service worker in `public/sw.js` caches the basemap style, glyphs and sprites but neither the TileJSON nor any tile. Point forecasts survive only as the 300 most recent IndexedDB entries (`src/data/cache.ts`).

Reading weather offline also carries a safety risk the online app does not have: with « maintenant » selected, `pickIndex` in `src/layers/controller.ts` takes the nearest step without flagging it, so an expired download would be drawn as the current wind.

### Requirements

**Region download**
- R1. From the map, the user saves the visible area as a named offline region holding the basemap, the wind, gust and wave fields for the next 48 h (24 h selectable), and the point forecasts of favourites and current route waypoints inside the area.
- R2. Before any download starts, the dialog shows the estimated size of each part and of the whole, the weather model with the last time it covers, and the storage available; the download cannot start when the estimate exceeds a budget (KTD9), and the dialog says which one.
- R3. During the download the user sees bytes and items done per part and can cancel; a cancelled or interrupted region is kept as incomplete and can be resumed or deleted.
- R4. The list of regions shows, for each: name, model and run time, download time, the time its forecast ends, size and state (complete, incomplete, expired, erased by the browser), with « Mettre à jour » and « Supprimer ».

**Reading offline**
- R5. With no network the app starts and shows, inside a complete region: the basemap, the downloaded layers with particles for every downloaded step, and the point panel of each pinned place.
- R6. The timeline marks the downloaded window; offline, a step outside it shows an explicit « non téléchargé » status and an empty field.
- R7. Offline, a layer or model that is not in the region is reported as not downloaded, not as a generic network error.
- R8. A « Hors ligne » badge is visible whenever the app has no network, and opens the list of regions.

**Data age**
- R9. Every weather value read from a region carries its run time and its download time, on the timeline readout and in point panels.
- R10. A downloaded step is never drawn as current when it is not: when « maintenant » is more than 3 h past the last downloaded step, the map says the downloaded forecast has ended and draws no field.

**Platform**
- R11. The feature works in Safari on iPhone and in the installed home-screen app: the download runs in the foreground with the screen kept awake, pauses when the app is hidden and resumes without re-fetching what is already stored.
- R12. Storage is requested as persistent when a download starts; when the browser does not grant it and the app is not installed, the dialog warns that Safari may erase the region after 7 days without a visit.
- R13. A region whose cache the browser erased is listed as erased, never silently missing.

**Etiquette towards data providers**
- R14. Every download is started by the user; nothing is refreshed in the background.
- R15. Basemap downloads stay inside OpenFreeMap's published offline limits (KTD7).
- R16. Point forecasts go through the existing budget ledger; weather files are read with the existing parallel cap.

### Key Decisions

- **The region is the visible map area, not a drawn shape.** One gesture fewer on a phone, and the bbox the user sees is the bbox stored. Governs R1.
- **Three layers by default: wind, gusts, waves; the user can untick gusts and waves.** They are the fields a passage decision rests on; each extra layer adds 15 to 35 MB. Governs R1, R2.
- **The weather model is the one selected on the map when it covers the region, shown in the dialog with a picker.** A sailor on French coasts will choose AROME (hourly, about twice the bytes); the default follows what is on screen so the downloaded map matches it. Governs R1, R2.
- **Whole fields, not the region's band.** The map already reads a whole field per step; downloading the same blocks keeps one read path online and offline. Governs R5.
- **An expired region is kept until the user deletes it.** Past 48 h at sea the old forecast is still the only one aboard; R10 keeps it from passing as current. Governs R4, R10.

### Acceptance Examples

- AE1. Covers R2. Given a view of 3° × 1.7° over southern Brittany and the default ECMWF model, the dialog shows roughly « Carte 27 Mo · Météo 60 Mo · Points 1 Mo » and an enabled download button.
- AE2. Covers R2, R15. Given a view of 9° × 7°, the dialog asks the user to zoom in and the download button is disabled.
- AE3. Covers R6. Given an ECMWF region downloaded at 21:00 for 48 h, offline, stepping to +51 h shows « Hors ligne : ce pas de temps n’a pas été téléchargé » and the field is cleared.
- AE4. Covers R10. Given the same region opened offline 60 h after the download with « maintenant » selected, the map shows « La prévision téléchargée s’arrête le … » and no field; scrubbing back into the window shows the field with its run and download time.
- AE5. Covers R3. Given a download interrupted at 40 %, « Reprendre » finishes it and the byte counter starts from what is already stored.
- AE6. Covers R13. Given a region whose cache was deleted by the browser, the list shows « Effacée par le navigateur » with « Télécharger à nouveau » and « Supprimer ».

### Scope Boundaries

**Deferred to Follow-Up Work**
- Seamarks (OpenSeaMap raster overlay) offline: it starts at zoom 9 and needs its own tile etiquette check.
- Route tool forecasts offline (along-route sampling and the routing wind grid): their request URLs depend on the departure time, so they need a pinned request shape of their own.
- Extending the window past the chosen model's horizon with its fallback models (`extendTimeline` in `src/data/horizon.ts`).
- More layers in a region (pressure with isobars, rain), a longer window, a drawn or route-buffer region shape.
- Reading only the region's band of each field (`bounds` in `@openmeteo/weather-map-layer`): several times fewer bytes, but the renderer must then request the same crop offline.
- Radar and satellite frames: observation loops are short-lived and useless after a few hours.

**Considered and not built**
- Background download (Background Fetch, Background Sync): absent from Safari, so it cannot serve the iPhone target. Revisit if WebKit ships it.
- Automatic refresh of a region when a newer run appears: it would spend the user's data plan and the providers' bandwidth without a request (R14).
- A probe request to detect "connected but no internet": the data clients already report every failure and success (KTD6). Revisit if the badge proves wrong in captive-portal marinas.
- Compressing or re-packing blocks: the `.om` blocks are already compressed.
- Split view (side B) offline support beyond what falls out of the shared caches: the second map is a comparison tool, not a passage tool.

---

## Planning Contract

### Key Technical Decisions

- KTD1. **One Cache API cache per region, named `kornog-offline-<id>`, holding everything of that region.** Basemap responses under their real URLs, weather blocks under the reader's synthetic block URLs, one metadata entry per `.om` file under its real URL, point forecasts under their API URLs. Deleting a region is one `caches.delete`. The `activate` cleanup in `public/sw.js` only removes `kornog-shell-*` and `kornog-basemap-*`, so these caches survive a worker update. Rejected: writing into the existing rolling caches, whose eviction (oldest block first, 300 newest responses) would drop pinned data.
- KTD2. **A manifest index in `localStorage` (`kornog.offline.v1`) describes every region; the caches hold the bytes.** The index is read synchronously at boot for the badge, the list and the in-page lookups. At boot each region is reconciled with `caches.has`: an index entry without its cache becomes `erased` (R13). When `localStorage` is unavailable (`safeStorage()` returns undefined) the feature is disabled with a message.
- KTD3. **Weather blocks are read through a pinned block cache that wraps the rolling one.** `omBlockCache()` returns a `BlockCache<string>` that, for a file listed in a region, reads the block from that region's cache and otherwise delegates to the existing `BrowserBlockCache`. During a download it runs in capture mode for the files of the plan: it calls the block's fetch function itself under its own limit of 6 parallel fetches, writes the block only to the region cache with the same headers the library writes (`X-Om-File-Size`, `X-Om-Created-At`), and counts bytes and failures. This is needed because `BrowserBlockCache.prefetch` swallows every error, so the library alone cannot tell the downloader that a step is incomplete. Blocks are stored as synthetic `200` responses, so the Cache API's refusal of `206` responses does not apply.
- KTD4. **The service worker answers the `.om` `HEAD` request offline.** `OmHttpBackend.asCachedReader` issues a `HEAD` for the file size before any cached block is used, so a fully cached file is unreadable offline without it. The worker answers from the region first: when a region holds the metadata entry for that URL it builds a `200` response with `Content-Length` and `Last-Modified` from it at once (a published run file never changes, and a phone with a signal that never answers would otherwise stall the reader for its 30 s timeout per attempt); with no entry the request goes to the network untouched.
- KTD5. **The service worker serves OpenFreeMap from any cache on a miss and never writes tiles itself.** Style, TileJSON (`/planet`), glyphs and sprites stay stale-while-revalidate, with a fallback to `caches.match` across all caches; the TileJSON path is added to that rule. Tiles (`/planet/<version>/z/x/y.pbf`, `/natural_earth/…`) are cache-first across all caches, then network, without a write: only a user-started download stores tiles (R14, R15).
- KTD6. **Offline is a connectivity state fed by the browser and by the data clients.** `navigator.onLine` and the `online`/`offline` events set it; a reporting wrapper around the fetch functions injected into `RunResolver` and `PointClient` records each network failure and success, so neither class changes for this and a phone that claims to be online with no signal still turns the badge on after a failed request and off after the next success. A request that ends on its own timeout counts as a failure. The state drives the badge and the fallbacks; it never stops a network attempt by itself (U7).
- KTD7. **Basemap content and limits.** For the region's bbox: every tile from zoom 0 up to the highest zoom, at most 14, whose cumulative tile count stays at or under 3,000; the positron and dark styles; the TileJSON; the sprite sheets at 1x and 2x; glyph ranges 0-255, 256-511 and 8192-8447 of the three font stacks the styles use; the Natural Earth raster tiles up to zoom 6. Four parallel requests at most, a 50 MB ceiling per region, CORS mode only, and a response that is not `ok` or is `opaque` is treated as a failure. These are OpenFreeMap's published limits for offline downloads; a web app is exempt from the unique User-Agent rule. Larger areas are saved as several regions, each started by the user. A bbox wider than 8° or taller than 6° is refused.
- KTD8. **Offline, the basemap style is pinned to the region.** `loadBasemap` replaces the vector source's TileJSON `url` with the region's recorded tile template and sets `maxzoom` to the region's highest downloaded zoom, so MapLibre overzooms the deepest stored tile instead of requesting missing ones, and a newer weekly tile version in the cached TileJSON cannot point at tiles that were never stored. The pinned source keeps the attribution recorded from the TileJSON at download time. Applied only while the connectivity state is offline and the map centre is inside a region. `loadBasemap` asks a region provider registered at boot, so the first load of an app opened offline, a theme change, the split view and a connectivity change all pin the same way; the basemap is reloaded when the state has held for 5 s after a change, so a marginal signal does not make it flash.
- KTD9. **Budgets.** Per region: basemap as in KTD7; weather at most 150 MB; at most 12 pinned places. Across regions: 500 MB. A download is refused when its estimate exceeds 80 % of `quota − usage` from `navigator.storage.estimate()`. During a download, measured bytes replace estimates; crossing a budget or a `QuotaExceededError` stops the download and leaves the region incomplete.
- KTD10. **Size estimate method.** Basemap: tile count per zoom from the bbox times a per-zoom average (zoom ≤ 8: 90 KB, 9–10: 45 KB, 11–14: 15 KB), plus 1.5 MB for style assets. Weather, per source: one `HEAD` on one file of the run gives its length; bytes per step = `length ÷ published variable count × raw variables read × 1.5 + 512 KB`, capped at the file length; times the number of steps. Points: 120 KB per place. After the first step of each source is stored, its measured size replaces the estimate for the remaining steps.
- KTD11. **Weather content.** Sources are resolved with `resolveSource` exactly as the map does: the atmosphere model for `wind_speed_10m` and `wind_gusts_10m`, the selected wave model for `wave_height`. Steps are every published step from the one before now to now + 48 h (or 24 h), limited to the chosen model's own horizon. Each step is stored with the same call the timeline prefetch uses, `prefetchVariable(url, variable, null)`, one file at a time.
- KTD12. **The run index offline comes from the manifest.** The manifest stores each source's run description (reference time, valid times, variables, extension run). When `RunResolver.load` fails with a connection error and a region holds that domain, the resolver returns runs rebuilt from it, flagged with the download time. A definite miss (404, invalid document) keeps its current meaning. When connectivity returns, flagged states are dropped so the next render resolves live.
- KTD13. **Point forecasts are pinned behind the existing `ResponseCache` interface.** A composite cache returns the newer of the IndexedDB entry and the region entry; `PointClient` is unchanged, so its existing stale path (`stale: true`, `fetchedAt`) produces the « Données hors ligne du … » banners already in the panels. Per place the downloader requests the three URLs the point panel uses (`forecastWindUrl`, `forecastRestUrl`, `marineUrl`) through `PointClient.get`, one after the other, so each is counted by the ledger: about 3.6 weighted calls per place, 43 for 12 places, against ceilings of 500 per minute.
- KTD14. **Storage persistence and screen.** On « Télécharger », call `navigator.storage.persist()` and record the answer. Hold a screen wake lock for the duration, following `acquire`/`release` in `src/tools/position.ts`. On `visibilitychange` to hidden the download pauses; on return it resumes and re-requests the lock. Resume is a re-run of the same plan that skips every tile, block and response already in the region cache.
- KTD15. **« Mettre à jour » replaces the weather and points, keeps the tiles.** The new run is downloaded into the same cache; only after the new download completes are the entries of files that the new plan does not list deleted, and the previous run description stays in the manifest until then, so a failed update in port leaves the previous forecast usable and an update with no newer run published deletes nothing.

### High-Level Technical Design

Who answers a request when the network is gone:

```mermaid
flowchart LR
  subgraph Page
    Map[MapLibre basemap] 
    Reader[.om reader] --> PBC[Pinned block cache]
    PBC --> Rolling[Rolling block cache 400 MB]
    Runs[RunResolver] --> Manifest[(Manifest index, localStorage)]
    PC[PointClient] --> PRC[Pinned response cache] --> IDB[(IndexedDB responses)]
    Ctl[WeatherController] --> Runs
    Ctl --> Reader
    Conn[Connectivity state] --> Badge[« Hors ligne » badge]
    Runs -. failure / success .-> Conn
    PC -. failure / success .-> Conn
  end
  subgraph SW[Service worker]
    OFM[OpenFreeMap rule]
    HEAD[.om HEAD rule]
  end
  Region[(Cache kornog-offline-id)]
  Map -->|style, TileJSON, glyphs, sprites, tiles| OFM --> Region
  Reader -->|HEAD file size| HEAD --> Region
  PBC --> Region
  PRC --> Region
  Manifest -. names .-> Region
```

Region lifecycle:

```mermaid
stateDiagram-v2
  [*] --> Estimating: dialog opened
  Estimating --> Refused: over a budget or bbox too large
  Estimating --> Downloading: Télécharger
  Downloading --> Paused: app hidden
  Paused --> Downloading: app visible
  Downloading --> Incomplete: cancel, error, quota
  Incomplete --> Downloading: Reprendre
  Downloading --> Complete
  Complete --> Expired: now past the last step
  Complete --> Downloading: Mettre à jour
  Expired --> Downloading: Mettre à jour
  Complete --> Erased: cache missing at boot
  Incomplete --> [*]: Supprimer
  Complete --> [*]: Supprimer
  Expired --> [*]: Supprimer
  Erased --> [*]: Supprimer
```

Download order, chosen so an interrupted download is as useful as possible: style assets and tiles, then weather step by step in time order with wind first, then points.

### Sizes

Measured on 2026-12-21 against the live services, for the region `[-5.5, 47.2, -2.5, 48.9]` (southern Brittany, 3° × 1.7°):

| Part | Content | Basis | Estimate |
|---|---|---|---|
| Basemap | 1,427 tiles, zoom 0–12 | sampled tiles: 55–125 KB on land, 0.2–3 KB at open sea | 25 MB + 1.5 MB assets |
| Wind + gusts, ECMWF 0.25° | 17 steps (3-hourly) | file 43.3 MB, 121 variables, 3 raw variables read | 36 MB |
| Wind + gusts, AROME 2.5 km | 47 steps (hourly) | file 33.0 MB, 149 variables | 70 MB |
| Waves, ECMWF WAM 0.25° | 17 steps | file 1.48 MB, 4 variables, 2 read | 25 MB |
| Points | 12 places × 3 requests | 16-day hourly JSON | 1.5 MB |

Default region (ECMWF + WAM): about 90 MB. With AROME: about 125 MB. A 5° × 3.5° region reaches zoom 11 with 1,303 tiles; zoom 12 would need 4,841 and is excluded by KTD7.

### Assumptions

- The reader used by the map takes the cache instance passed in `fileReaderConfig.cache` from the page (`buildProtocol` in `src/layers/controller.ts`), so replacing what `omBlockCache()` returns redirects every block read. Confirmed on 2026-12-21 in `om-protocol.mjs` of 0.3.4: the protocol builds one shared reader on the page from the first settings it receives and keeps that `cache` instance, so the wrapper must be what `omBlockCache()` returns from its first call.
- The S3 bucket exposes `Content-Length` and `Last-Modified` to cross-origin `HEAD` requests (both are CORS-safelisted). An unexposed `ETag` reads as null in the library and is not needed.
- MapLibre overzooms a vector source whose `maxzoom` is lowered in the style (KTD8). Standard behaviour; U8 checks it in a browser.
- Whole-field block counts follow KTD10 closely enough for a pre-download estimate; the measured correction after the first step covers the error.
- The owner accepts 90 to 125 MB per region. A smaller default would mean the band read listed under deferred work.

### Risks & Dependencies

| Risk | Mitigation |
|---|---|
| Safari erases the origin's storage (storage pressure, or 7 days without a visit for a site that is not installed) | `persist()` on download, install hint (R12), reconciliation at boot (R13) |
| Home-screen app loses the wake lock or cannot re-acquire it after a switch away (reported before iOS 18.4, re-acquire unconfirmed) | pause and resume on visibility (KTD14); the lock is a comfort, resume is the guarantee |
| `@openmeteo/weather-map-layer` 0.3.4 and `@openmeteo/file-reader` 0.0.21 are pre-1.0: the `HEAD`-first open and the block key shape may change | versions are pinned exactly in `package.json`; U3 and U2 tests fix the block URL and header contract; a dependency bump re-runs the offline e2e |
| OpenFreeMap deletes an old tile version the pinned style still points to | irrelevant offline (tiles are local); online the style is never pinned (KTD8) |
| OpenFreeMap changes its offline limits | limits live in one constants block (U1) and are cited in « À propos » |
| Estimate too low for a noisy field | measured correction (KTD10) and hard stop on budget (KTD9) |
| A region downloaded on one theme is opened on the other | both styles and both sprite sets are stored (KTD7) |

### Sources

- OpenFreeMap FAQ, offline downloads (3,000 tiles, 50 MB, 4 parallel requests, web apps exempt from the User-Agent rule, separate user-started downloads for larger areas, attribution required): https://openfreemap.org/
- WebKit, "Updates to Storage Policy" (Safari 17: origin quota up to 60 % of disk for browser apps and home-screen apps, `QuotaExceededError` on overflow, whole-origin eviction, least recently used, `persist()` granted by heuristics such as home-screen installation; covers Cache API, IndexedDB, localStorage, service workers): https://webkit.org/blog/14403/updates-to-storage-policy/
- WebKit, "Full Third-Party Cookie Blocking and More" (7-day cap on script-writable storage in Safari; home-screen apps have their own counter): https://webkit.org/?p=10218
- Safari 18.4 release notes ("Fixed Wake Lock API for Home Screen Web Apps") and WebKit bug 254545: https://developer.apple.com/documentation/safari-release-notes/safari-18_4-release-notes , https://bugs.webkit.org/show_bug.cgi?id=254545
- Background Fetch support (Chrome and Edge only): https://caniuse.com/mdn-api_backgroundfetchmanager
- `Cache.put` rejects `206` responses: https://developer.mozilla.org/en-US/docs/Web/API/Cache/put
- Open-Meteo terms (free tier: under 10,000 calls a day, 5,000 an hour, 600 a minute; non-commercial; CC BY 4.0): https://open-meteo.com/en/terms
- Local learnings: `docs/solutions/best-practices/sailing-ui-never-show-unknown-wind-as-calm.md` (R9, R10, KTD13), `docs/solutions/best-practices/open-meteo-bills-under-14-days-as-14.md` (KTD13 keeps 16-day requests), `docs/solutions/performance-issues/load-025-degree-global-grid-first.md` (domain order used by KTD11).
- Code read for this plan: `public/sw.js`, `src/pwa.ts`, `src/layers/block-cache.ts`, `src/layers/prefetch.ts`, `src/layers/controller.ts`, `src/data/runs.ts`, `src/data/point-client.ts`, `src/data/cache.ts`, `src/map/basemap.ts`, `src/tools/position.ts`, and `BrowserBlockCache`, `BlockCacheBackend`, `OmHttpBackend` in `@openmeteo/file-reader` 0.0.21.

---

## Implementation Units

| U-ID | Title | Key files | Depends on |
|---|---|---|---|
| U1 | Region model, estimate and manifest index | `src/offline/regions.ts`, `src/offline/store.ts` | — |
| U2 | Service worker offline answers | `public/sw.js` | — |
| U3 | Pinned block cache | `src/offline/pinned-blocks.ts`, `src/layers/block-cache.ts` | U1 |
| U4 | Connectivity state and pinned run index | `src/offline/connectivity.ts`, `src/data/runs.ts`, `src/app.ts` | U1 |
| U5 | Pinned point responses | `src/offline/pinned-responses.ts` | U1 |
| U6 | Downloader | `src/offline/downloader.ts`, `src/offline/wake-lock.ts` | U1, U3, U5 |
| U7 | Map status and timeline offline | `src/layers/controller.ts`, `src/timeline/timeline.ts` | U1, U4 |
| U8 | Pinned basemap style | `src/map/basemap.ts` | U1 |
| U9 | Badge, regions dialog, wiring | `src/ui/offline-badge.ts`, `src/ui/offline-dialog.ts`, `src/main.ts` | U4, U6, U7, U8 |
| U10 | Offline end-to-end scenario and documentation | `tests/e2e/offline.spec.ts`, `README.md`, `src/ui/dialogs.ts` | U9 |

**Parallel work.** No two units in the same wave touch the same file.
- Wave 1: U1, U2.
- Wave 2: U3, U4, U5, U8.
- Wave 3: U6, U7.
- Wave 4: U9. Wave 5: U10.

U2 shares no code with the page: the cache name prefix `kornog-offline-` and the metadata header names of KTD4 are written in both `public/sw.js` and `src/offline/regions.ts`, and a U1 test reads `public/sw.js` to assert they match.

### U1. Region model, estimate and manifest index

**Goal:** the pure core: what a region is, which tiles and steps it needs, how big it will be, and where its description is stored.
**Requirements:** R1, R2, R4, R13, KTD1, KTD2, KTD7, KTD9, KTD10, KTD11.
**Dependencies:** none.
**Files:** `src/offline/regions.ts`, `src/offline/store.ts`, `tests/unit/offline-regions.test.ts`, `tests/unit/offline-store.test.ts`.
**Approach:**
1. `regions.ts`: region and manifest types; the limits of KTD7 and KTD9 as one constants block; tile enumeration for a bbox and zoom; the zoom ceiling; step selection for a window; the raw-variable table per layer (wind 2, gusts 1, waves 2); the estimate functions of KTD10; region state derived from manifest and clock (complete, incomplete, expired).
2. `store.ts`: load, save and delete manifests under `kornog.offline.v1` with `safeStorage()` and `parseStoredObject`; reconciliation against an injected `caches`-like object; lookups used by other units (region covering a point, region holding a file URL, region holding a domain); change subscription.
**Patterns to follow:** `src/tools/favourites.ts` for a validated `localStorage` list with listeners; `src/state/storage.ts`.
**Test scenarios:**
- The bbox `[-5.5, 47.2, -2.5, 48.9]` yields 1,427 tiles for zoom 0–12 and a zoom ceiling of 12; `[-6, 46, -1, 49.5]` yields 1,303 tiles to zoom 11 and a ceiling of 11.
- A 0.2° harbour bbox reaches zoom 14 and never exceeds it.
- A bbox 9° wide is refused with the "too large" reason; a bbox crossing the antimeridian is refused.
- Step selection on a 3-hourly run returns the step before now through now + 48 h; on a run that ends at +30 h it stops there and reports the shortened end.
- The weather estimate for a 43.3 MB file with 121 variables, 3 raw variables and 17 steps is 36 MB within 5 %; the per-step figure never exceeds the file length.
- An estimate above 150 MB of weather, above 500 MB across regions, or above 80 % of free quota each returns its own refusal reason.
- A region whose last step is in the past is `expired`; one with missing items is `incomplete`.
- Store: a manifest round-trips; corrupt JSON loads as an empty list; a region without its cache becomes `erased` after reconciliation; with no storage the store reports the feature unavailable.
- The cache prefix and metadata header names equal the literals in `public/sw.js`.
**Verification:** the two test files pass; no other module imports change.

### U2. Service worker offline answers

**Goal:** basemap requests and the `.om` file-size request succeed with no network when a region holds them.
**Requirements:** R5, R14, R15, KTD4, KTD5.
**Dependencies:** none.
**Files:** `public/sw.js`, `tests/unit/service-worker.test.ts`.
**Approach:**
1. Extend the OpenFreeMap rule: the TileJSON path joins stale-while-revalidate; a network failure with no entry in `kornog-basemap-v1` falls back to `caches.match` over all caches.
2. Add the tile rule of KTD5 (cache-first over all caches, then network, no write).
3. Handle `HEAD` for `openmeteo.s3.amazonaws.com` paths ending in `.om`: the synthetic response of KTD4 when a region holds the metadata entry, otherwise the network, whose failure propagates.
4. Update the header comment of the file; leave `SHELL`, `BASEMAP` and the `activate` filter as they are.
**Patterns to follow:** the `load()` harness with `FakeCaches` in `tests/unit/service-worker.test.ts`; extend `FakeCaches` with a global `match`.
**Test scenarios:**
- A tile present in a `kornog-offline-x` cache is returned without a network call.
- A tile absent from every cache is fetched and nothing is written to any cache.
- The TileJSON is served from `kornog-basemap-v1` when the network fails, and from a region cache when the basemap cache has no entry.
- A `.om` `HEAD` with no metadata entry and the network up returns the network response untouched.
- A `.om` `HEAD` with a metadata entry returns status 200 with that `Content-Length` and `Last-Modified` without a network call, whether the network is up, down or never answering.
- A `.om` `HEAD` with the network down and no entry rejects.
- A `GET` range request to a `.om` file is not handled by the worker.
- `activate` keeps `kornog-offline-*` caches alongside `kornog-om-*`.
**Verification:** the existing service worker tests still pass with the new ones.

### U3. Pinned block cache

**Goal:** weather blocks of a region are read from its cache and written there during a download, outside the rolling cache's eviction.
**Requirements:** R5, KTD3.
**Dependencies:** U1.
**Files:** `src/offline/pinned-blocks.ts`, `src/layers/block-cache.ts`, `tests/unit/pinned-blocks.test.ts`, `tests/unit/block-cache.test.ts`.
**Approach:**
1. First confirm the Assumption on the reader's cache instance by reading how `fileReaderConfig.cache` reaches `OmHttpBackend.asCachedReader`; stop if it does not hold.
2. `pinned-blocks.ts`: a `BlockCache<string>` over an inner cache, a pinned-file lookup from U1's store and a `caches` handle; `size`, `get` and `prefetch` as in KTD3; `beginCapture(regionCacheName, fileUrls)` returning a handle with `report()` (blocks, bytes, failures) and `end()`.
3. `block-cache.ts`: `omBlockCache()` returns the wrapper around the existing instance; the in-memory fallback stays unwrapped when `caches` is missing.
**Execution note:** write the cache-behaviour tests first; the block URL and header contract is what the service worker and the library both depend on.
**Patterns to follow:** block key and URL shape of `BrowserBlockCache` (`<fileUrl>/block/<n>`, `https://omfiles.local/cache/<encoded key>`).
**Test scenarios:**
- A block of a pinned file is returned from the region cache and the fetch function is not called.
- A block of an unpinned file goes to the inner cache.
- A pinned file whose block is missing falls through to the inner cache.
- `size` of a pinned file returns the stored `X-Om-File-Size`.
- In capture mode a fetched block lands in the region cache only, with its size header, and the report counts its bytes.
- In capture mode a failing fetch is counted as a failure and `prefetch` still resolves.
- In capture mode a block already in the region cache is not fetched again and adds nothing to the byte count of this run.
- No more than 6 capture fetches run at once.
- An abort signal rejects `get` and leaves no partial entry.
- `omBlockCache()` still returns one shared instance with the 256 KB block size.
**Verification:** unit tests pass; the map still loads a wind field in the dev server with an empty manifest.

### U4. Connectivity state and pinned run index

**Goal:** the app knows when it is offline, and the run resolver answers from a region when it is.
**Requirements:** R5, R8, R9, KTD6, KTD12.
**Dependencies:** U1.
**Files:** `src/offline/connectivity.ts`, `src/data/runs.ts`, `src/app.ts`, `tests/unit/connectivity.test.ts`, `tests/unit/runs.test.ts`.
**Approach:**
1. `connectivity.ts`: state `online | offline` with subscribers, fed by an injected navigator and window and by `reportFailure()` / `reportSuccess()`; a `reportingFetch(connectivity, fetch)` helper that calls them (a rejection is a failure, any HTTP response a success, an abort whose `signal.reason` is a `TimeoutError` a failure, any other abort neither).
2. `runs.ts`: `RunResolver` takes an optional offline provider (`runsFor(domain)` returning the stored run description and download time); on a connection failure it returns flagged runs per KTD12; `DomainRuns` gains an optional `offline: { savedAt }`; a method drops flagged states.
3. `app.ts`: `AppContext` gains optional `connectivity` and `offline` (the U1 store) fields so later units compile before U9 wires them.
**Patterns to follow:** injected fetcher and `isDefinitiveMiss` in `src/data/runs.ts`; listener sets as in `RunResolver.onNewRun`.
**Test scenarios:**
- `offline` event sets the state to offline; `online` sets it back; subscribers hear each change once.
- `navigator.onLine` true and one reported failure gives offline; the next reported success gives online.
- `reportingFetch` reports a rejection as a failure and a 404 as a success, and reports nothing when the caller's signal aborted.
- A request aborted by the timeout of `withTimeout` is reported as a failure.
- A fetch rejection with a stored run for the domain resolves to runs whose steps equal the stored valid times, flagged with the download time.
- A fetch rejection with no stored run keeps the current behaviour (null, transient failure recorded).
- A 404 with a stored run still marks the domain unavailable.
- Stored runs with an extension run rebuild the same merged steps as `mergeRuns`.
- Dropping flagged states makes the next `resolve` hit the network again; unflagged states are kept.
- `poll` on a flagged domain offers a newer run when one appears.
**Verification:** `tests/unit/runs.test.ts` and `tests/unit/runs-accepted.test.ts` pass unchanged plus the new cases.

### U5. Pinned point responses

**Goal:** point forecasts stored in a region are found by the existing point client when the network fails.
**Requirements:** R5, R9, KTD13.
**Dependencies:** U1.
**Files:** `src/offline/pinned-responses.ts`, `tests/unit/pinned-responses.test.ts`.
**Approach:** a `ResponseCache` built from an inner cache, U1's store and a `caches` handle. `get` returns the entry with the later `savedAt` between the inner cache and any region cache holding the URL. `set` writes to the inner cache only. A `pin(regionCacheName, url, data, savedAt)` function stores a JSON response with its save time in a header.
**Patterns to follow:** `MemoryCache` and `IdbCache` in `src/data/cache.ts`.
**Test scenarios:**
- A URL only in a region cache is returned with its pinned `savedAt`.
- A URL in both is returned from whichever is newer.
- A URL in neither returns undefined.
- With `PointClient` on top and a failing fetcher, `get` resolves `stale: true` with the pinned `fetchedAt` (integration with the real `PointClient` and a `MemoryCache`).
- With a working fetcher and an expired TTL, the network answer wins and is written to the inner cache only.
- A corrupt pinned body is treated as absent.
**Verification:** unit tests pass; `tests/unit/point-client.test.ts` is untouched and passes.

### U6. Downloader

**Goal:** run, pause, resume, cancel, update and delete a region download within the budgets, reporting progress.
**Requirements:** R1, R3, R11, R12, R14, R15, R16, KTD7, KTD9, KTD10, KTD11, KTD13, KTD14, KTD15.
**Dependencies:** U1, U3, U5.
**Files:** `src/offline/downloader.ts`, `src/offline/wake-lock.ts`, `tests/unit/offline-downloader.test.ts`.
**Approach:**
1. Dependencies are injected: fetch, `caches`, U1 store, a `warm(file, signal)` function (the reader's `prefetchVariable`), the capture API of U3, `PointClient`, `pin` of U5, `resolveSource`, storage manager, clock, visibility source.
2. `plan(request)`: resolve sources and steps, list tiles and assets, pick places (route waypoints first, then favourites nearest the centre, 12 at most), issue the sizing `HEAD`s, return the estimate and any refusal.
3. `start(plan)`: write the manifest as incomplete, call `persist()`, take the wake lock, then the three phases in the order given in the design section; each stored item updates the manifest's counters; the manifest is saved after every weather step so a kill loses one step at most.
4. Weather step: begin capture for the step's files, call `warm` per variable, read the report, retry the step once on failure, then record it as stored or missing. Store the file's metadata entry (KTD4) before its blocks.
5. `cancel`, pause on hidden, resume on visible, `update(regionId)` per KTD15, `remove(regionId)` deleting cache then manifest.
6. `wake-lock.ts`: request, release and re-request on visibility, tolerant of refusal.
**Technical design** (directional, not a specification):

```
start(plan):
  manifest.state = incomplete; save
  persist(); wakeLock.acquire()
  for asset in plan.assets, 4 at a time: skip if cached; fetch cors; require ok and not opaque; put; count
  for step in plan.steps (time order): for source in [wind, gusts, waves]:
      capture = blocks.beginCapture(cache, [fileUrl]); warm(...); r = capture.report()
      r.failures ? retry once : mark stored; correct estimate; enforce budgets; save manifest
  for place in plan.places: for url in [wind, rest, marine]: r = client.get(url); if !r.stale: pin(...)
  manifest.state = complete; save; wakeLock.release()
```

**Patterns to follow:** `StepPrefetcher` in `src/layers/prefetch.ts` for abortable sequential reads with injected dependencies; `acquire`/`release` in `src/tools/position.ts`.
**Test scenarios:**
- A plan with 5 tiles, 2 steps and 1 place ends complete, with each tile in the region cache, both steps recorded, three pinned responses and the manifest counters equal to the stored bytes.
- Never more than 4 basemap requests are in flight.
- An opaque or non-ok tile response is not stored and the region ends incomplete with that tile listed as missing.
- A step whose capture reports a failure is retried once; a second failure records the step as missing and the download continues with the next step.
- Cancel during the weather phase stops within the current file, keeps what is stored and leaves the region incomplete.
- Resume after a cancel fetches only the missing tiles and steps; no stored URL is requested again.
- Measured bytes crossing the 150 MB weather budget stop the download and name the budget.
- A `QuotaExceededError` from a cache write stops the download with a storage message and an incomplete region.
- Hidden visibility pauses before the next item; visible resumes; the wake lock is released and re-requested.
- `persist()` returning false is recorded in the manifest.
- A place whose marine request fails (inland, HTTP 400) still pins its two forecast responses.
- A stale result from the point client is not pinned.
- Update: entries of files absent from the new plan are deleted only after the new run completes; a failed update leaves the old steps readable.
- Update with the same run still current: no block is fetched again, nothing is deleted and the region stays complete with its weather readable.
- Remove deletes the cache and the manifest entry, including for an erased region.
- With 30 favourites in the bbox and a 3-waypoint route, the 12 places are the 3 waypoints and the 9 favourites nearest the centre.
**Verification:** unit tests pass with fakes only; no network in the test run.

### U7. Map status and timeline offline

**Goal:** the map and the timeline tell the truth about downloaded, missing and expired steps.
**Requirements:** R6, R7, R9, R10, KTD12.
**Dependencies:** U1, U4.
**Files:** `src/layers/controller.ts`, `src/timeline/timeline.ts`, `src/styles/mobile.css`, `tests/unit/controller.test.ts`, `tests/unit/timeline-offline.test.ts`.
**Approach:**
1. `MapStatus` gains `offline?: { savedAt: number; steps: number[] }` whenever connectivity is offline and the store holds the shown step's file, with the download time and the stored step times taken from that region. It does not depend on the runs being flagged: an app that was open when the signal dropped has unflagged runs and must still show the download time (R9).
2. While connectivity is offline, the controller asks the store whether the file and variable are stored. When `navigator.onLine` is false and the step, layer or model is not stored, it clears the field, flow and isolines and emits `unavailable` with the reason of R6 or R7 without a request. When the offline state comes only from a reported request failure, or no region exists, the load is attempted as today, and the not-downloaded reason replaces the network error only if that load fails and the file is not stored.
3. With `time === null` and flagged runs, a nearest step more than 3 h before now emits `unavailable` with the reason of R10; `pickIndex` reports it instead of returning silently.
4. The timeline prefetch is skipped while offline.
5. Timeline: a band drawn like the horizon mark over the stored steps only, so a step that failed to download leaves a gap; the run label becomes « prévision du … UTC · téléchargée le … » when `status.offline` is set, and on compact screens that line stays visible in the collapsed bottom bar while `status.offline` is set (`src/styles/mobile.css` hides `.timeline__sub` there today).
6. On a connectivity change to online, flagged resolver states are dropped and the current view re-rendered.
**Patterns to follow:** the `network` error branch and `horizonEnd` handling in `renderStep`; `tl-horizon` drawing in `src/timeline/timeline.ts`; the harness in `tests/unit/controller.test.ts`.
**Test scenarios:**
- Covers AE3. Offline, a step outside the stored window emits `unavailable` with the not-downloaded reason and clears the field.
- Offline, a stored step emits `ready` with `offline.savedAt` set.
- Offline, the temperature layer (not stored) emits `unavailable` with the layer-not-downloaded reason, not `error`.
- Covers AE4. Offline with « maintenant » 12 h past the last stored step, the status is `unavailable` with the ended reason; 2 h past, the last step is drawn.
- Online with the same region present, a step outside the window loads from the network as before.
- No prefetch runs while offline.
- Timeline: the band covers each stored step and leaves a gap over a missing middle step; the label carries the download date only when `status.offline` is set, and the timeline root carries the class that keeps it visible on compact screens.
- With `navigator.onLine` true, one reported failure and no region, a step loads from the network as before.
- Runs resolved online, then connectivity offline: a stored step emits `ready` with `offline.savedAt` set.
- Going online drops the flag and the next status has no `offline` field.
**Verification:** existing controller tests pass; the new cases pass.

### U8. Pinned basemap style

**Goal:** offline, the basemap draws from the region's tiles at any zoom.
**Requirements:** R5, KTD8.
**Dependencies:** U1.
**Files:** `src/map/basemap.ts`, `tests/unit/basemap.test.ts`.
**Approach:** a pure `pinStyle(style, region)` that swaps the vector source to the region's tile template with its highest zoom and caps the raster source at its stored zoom; `pinStyle` sets the attribution recorded in the manifest on the pinned source. `loadBasemap` asks a provider set through an exported `setBasemapRegionProvider` for the region to pin (none by default) and applies it before `prepareStyle`, so its three callers (`src/map/map.ts`, `src/map/split.ts`, the theme swap in `src/main.ts`) need no change. The in-module style cache keeps the unpinned style.
**Patterns to follow:** `prepareStyle` and its tests.
**Test scenarios:**
- The pinned vector source has `tiles` equal to the region's template, the region's `maxzoom`, the recorded attribution and no `url`.
- With a provider returning a region, `loadBasemap` returns the pinned style; with the default provider it returns the unpinned one.
- Without a region the style is unchanged.
- Pinning then preparing keeps the coastline layers on the vector source.
- The cached unpinned style is not mutated by a pinned load.
**Verification:** unit tests pass. The browser check of overzoom is part of U9, because the service worker is not registered in the dev server and no region can be downloaded before U6 and U9.

### U9. Badge, regions dialog, wiring

**Goal:** the user-facing feature: the badge, the dialog with estimate, progress and list, and the construction of the offline services in the app.
**Requirements:** R1, R2, R3, R4, R8, R11, R12, R13.
**Dependencies:** U4, U6, U7, U8.
**Files:** `src/ui/offline-badge.ts`, `src/ui/offline-dialog.ts`, `src/ui/icons.ts`, `src/styles/offline.css`, `src/main.ts`, `tests/unit/offline-ui.test.ts`.
**Approach:**
1. `main.ts`: build the store, connectivity, pinned response cache (around `createCache()`), downloader; give `RunResolver` the store as its offline provider and a `reportingFetch`, give `PointClient` the pinned cache and a `reportingFetch`; reconcile at boot; register the basemap region provider (KTD8) before `createMap`; reload the basemap once the connectivity state has held for 5 s after a change; show the controller's offline `unavailable` reason as a persistent notice with a stable id, removed when the status is ready again (the legend line that carries it is hidden under 767 px); add the toolbar entry « Zones hors ligne » and the badge to the top bar, in both the map and the no-map shells.
2. Badge: hidden online; « Hors ligne » offline, with the covering region's name when the map centre is inside one; a button that opens the dialog; announced through `ctx.announce` on change.
3. Dialog (native `dialog`, as the settings and about dialogs): « Nouvelle zone » form (name, 24 h / 48 h, model, gusts and waves checkboxes), the estimate block of R2 refreshed on each change, the install and persistence hint of R12, then the progress view with « Annuler »; below, the list of R4 with its actions and a confirmation before delete. The hint says to add Kornog to the home screen first and download from the installed app, because on iPhone a region saved in Safari does not carry over to it. Closing the dialog does not cancel a download: a persistent notice shows its progress with « Ouvrir », then its completion or the reason it stopped, also through `ctx.announce`; reopening the dialog returns to the progress view and an incomplete row says why it stopped. Offline, the list comes first, the form is replaced by « Connexion nécessaire pour télécharger » and the download, update and resume actions are disabled (delete stays). Online, the estimate shows « Estimation en cours… » with the button disabled until it arrives, and a failed estimate shows a message with « Réessayer ».
4. French strings only; sizes in Mo with one decimal under 10 Mo; dates with `Intl.DateTimeFormat('fr-FR')`.
**Patterns to follow:** `src/ui/dialogs.ts`, `src/ui/notices.ts`, the `h()` helper and `ICONS`, token usage in `src/styles/tools.css`; all controls keyboard-operable with visible focus.
**Test scenarios:**
- Covers AE1. The estimate block shows the three parts and the total from a fake plan, and the button is enabled.
- Covers AE2. A refused plan shows its reason and disables the button.
- Progress events update the per-part counters and the progress element's `aria-valuenow`.
- « Annuler » calls the downloader's cancel and the row becomes incomplete with « Reprendre ».
- Covers AE6. An erased region shows « Effacée par le navigateur » and its two actions.
- An expired region shows « Périmée » with the time its forecast ended.
- Delete asks for confirmation and removes the row after the downloader resolves.
- The badge is hidden online, visible offline, and names the region covering the map centre.
- With `persist()` refused and no standalone display mode, the 7-day hint is shown; in standalone mode it is not.
- With storage unavailable the toolbar entry opens a message instead of the form.
- Closing the dialog during a download leaves it running and shows the progress notice; completion and failure each raise their notice.
- Offline, the list precedes a « Connexion nécessaire » line and the download, update and resume buttons are disabled.
- A pending estimate disables the button; a failed estimate shows « Réessayer ».
- An offline `unavailable` status raises the persistent notice and a `ready` status removes it.
**Verification:** in the dev server, a small region downloads with visible progress, appears in the list and can be deleted; on the production preview build (`npm run build`, then `npm run preview`), with the network disabled after a download and the page reloaded, the basemap draws and zooming past the stored zoom shows overzoomed tiles rather than blanks; `tsc` is clean with the optional context fields now always set.

### U10. Offline end-to-end scenario and documentation

**Goal:** prove the whole path in a real browser and tell users and deployers what the feature does.
**Requirements:** R5, R6, R8, R9, R15.
**Dependencies:** U9.
**Files:** `tests/e2e/offline.spec.ts`, `README.md`, `src/ui/dialogs.ts`.
**Approach:**
1. One Playwright scenario on the production build with the service worker active: open a small view near Brest with one favourite seeded in `localStorage`; create a region with 24 h, wind only; wait for « complète »; `context.setOffline(true)`; reload.
2. Assert: the badge reads « Hors ligne »; the map status is ready and the timeline label contains « téléchargée le »; the map canvas has non-empty pixels; stepping past the window shows the not-downloaded message; the favourite's panel shows « Données hors ligne du »; then `setOffline(false)` and the badge disappears. The offline assertions run at an iPhone viewport and check that the download-date line and the not-downloaded message are visible, not only present. Offline is produced with `context.setOffline(true)` and, in the same step, by aborting every request to the weather, tile and API hosts with `context.route`, in case `setOffline` does not cut the service worker's own requests (not verified).
3. The scenario uses the live services like the rest of the suite, with a longer timeout; it is the only place that proves the service worker's `HEAD` answer and the reader's block path together.
4. `README.md`: a short section on offline regions, their limits and the iPhone checklist below. « À propos »: one sentence on offline copies of the basemap and forecasts and their attribution.
**Test scenarios:**
- The scenario in step 2, as one test.
- `Test expectation: none` for the documentation edits.
**Verification:** `npm run e2e` passes with the new spec; the existing specs are unaffected.

---

## Verification Contract

| Gate | Command | Applies |
|---|---|---|
| Types | `npx tsc --noEmit` | every unit |
| Unit tests | `npm test` | every unit |
| End-to-end | `npm run e2e` (builds first) | U9, U10; run once after U7 and U8 to catch regressions on the map |
| Licences | `npm run licenses` | once at the end; no dependency is added |

Manual iPhone check, by the owner, on iOS 18.4 or later, in Safari and in the home-screen app:
1. In port, on Wi-Fi, in the app where the region will be used (a region saved in Safari is not in the home-screen app): open « Zones hors ligne », save the visible area, confirm the size shown, let it finish with the screen staying on.
2. Switch to another app mid-download and return: the download resumes and the counter does not restart.
3. Airplane mode, close and reopen the app: the badge shows, the basemap and wind draw, the timeline band matches the list's end time, a favourite's panel carries its offline date.
4. Step past the window: the not-downloaded message appears and no field is drawn.
5. Delete the region: the storage figure in the dialog drops.

---

## Definition of Done

- Every requirement R1 to R16 is met and each acceptance example passes as a unit or end-to-end test.
- All four gates of the Verification Contract are green on the final commit, and each unit's commit is green on the gates that apply to it.
- With an empty manifest the app behaves as before: no extra request, no badge, the block cache budget unchanged.
- No runtime dependency added; no backend, workflow file or paid service introduced.
- All new UI strings are French; new controls are keyboard-operable and pass the existing accessibility check.
- Code from abandoned approaches is removed from the diff.
- The iPhone checklist is handed to the owner with the commits; its result is the owner's to record.

---

## Open Questions

Deferred to implementation, none blocking:
- Whether Safari pads opaque responses in the Cache API as Chromium does. Not verified; KTD7 never stores an opaque response, so the answer does not change the design.
- Whether the wake lock can be re-acquired after leaving and returning to the home-screen app on current iOS. The Safari 18.4 notes confirm the API works there; the re-acquire case is unconfirmed. KTD14's resume does not depend on it.
- The exact glyph ranges the two styles request for French, Breton and English place names; KTD7 lists the expected three, U6 adds any range seen in a browser session over the Atlantic coast.
