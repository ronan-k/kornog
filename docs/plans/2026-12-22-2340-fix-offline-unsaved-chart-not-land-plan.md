---
title: "fix: Offline, a part of the chart that is not saved must not read as land"
type: fix
status: active
date: 2026-12-22
depth: lightweight
---

# fix: Offline, a part of the chart that is not saved must not read as land

## Problem

Without a network, next to a saved region or far from any, the chart view paints the whole screen
in the colour of the land. A sailor reads a coast where there is open sea, or no sea at all.

Reproduced on the production build (region « Rade de Brest », then no network):

- Chart at 47.3 N 3.2 W zoom 10 (Belle-Île), and at 48.33 N 4.75 W zoom 12: one flat sand colour.
- The weather view of the same places does show a coastline, coarse.

## Cause

The basemap tiles of a region are stored from zoom 0 up to its ceiling for the box of the region,
so every place on Earth has at least a zoom 0 tile, and the surroundings of a region have tiles of
zoom 5 to 8. MapLibre shows the nearest ancestor that loads in place of a tile that failed, and it
asks for that ancestor when it next updates its sources.

- A tile the network refused only raises an error event; nothing has the sources looked at again.

The weather view redraws all the time, so the climb goes on. The chart is still: the climb stops
after one or two steps and the stored ancestor is never asked for. Checked in the tile manager of
maplibre-gl 6.23 (`_loadTile`), and on a live map: tiles 10, 9, 8 errored, 7 never requested.

## Requirements

- R1. A still map keeps climbing to the nearest tile that loads after a network failure.
- R2. Where the climb ends without any tile, the chart shows a neutral surface that is neither the
  land colour nor the water colour, and its key says so in words.
- R3. Where the tile on screen is two zoom levels or more coarser than the scale asks for (an
  ancestor, or a region saved at a lower zoom), the key says the coastline is approximate.
- R4. Nothing is said or painted while tiles are simply loading, or online with full detail.
- R5. When the network returns, the failed basemap tiles are asked for again.

## Units

- U1. `src/map/tile-fallback.ts`: a watch of the basemap tiles started with the map (so that the
  right half of the split view has heard its whole climb): on a failed tile of the vector source it
  has the map look at its sources again, and it keeps what became of every tile. Wired in
  `create-map.ts` and `split.ts`. Unit test with a fake map.
- U2. `src/map/basemap-feed.ts`, pure: remembers which basemap tiles loaded or failed; for a view
  answers `exact`, `coarse` or `none`, and the tiles with nothing. Unit tests: loading says nothing,
  a failed tile with a loaded ancestor two levels up is coarse, one level up is exact, a full failed
  climb is none, a pinned source with a low ceiling is coarse, a later load clears a failure.
- U3. `basemap.ts`: source and fill layer `kornog-unread` (token `--chart-unknown`), chart look only,
  above the water fill. `chart-overlays.ts`: feeds U2 from the map's `sourcedata` and `error`
  events, writes the tiles with nothing into the source, adds `coast` to its state, and on
  reconnection reloads the vector source if tiles had failed.
- U4. `chart-key.ts`: `coastNote`, shown like the note about marks. Unit test of the wording.
- U5. `tests/e2e/chart-unsaved.spec.ts`: service worker blocked, tiles deeper than zoom 7 refused,
  every other remote host refused; the chart of Belle-Île at zoom 10 shows water and the note
  « approximatif »; with every tile refused, the grey surface and the note « Pas de carte ici ».

## Not in scope

- The weather view: a missing coast there is a missing line, not a false land.
- The app's own readers of water tiles (depth tiles, land veil, route coast): they answer
  « unread » when the exact tile is missing, and say so already.

## Risks

- `_update` is an internal method of the map. The call is guarded, and the end-to-end test fails if
  a later version drops it.

## After the independent review

Folded in before publishing:

- The climb is counted from the zoom of the view, not from the deepest tile: above zoom 14, or over
  a region saved at a low zoom, the grey and the note were missing.
- On reconnection the failed tiles are asked for again one by one (`refreshTiles`); setting the same
  address on the source left them waiting for ever. What is said stays until a tile answers. A
  basemap tile that fails also has the network checked, so that its return is heard.
- A region saved two levels short of the scale says so with no tile failing.
- A place drawn from tiles loaded at a closer zoom (just after zooming out) is not painted grey.
- A tile that stays on screen is kept in the memory of the feed.
- Wording made less blunt; a darker grey in the light theme.

Left as it is:

- A tilted map or the globe mixes zoom levels; the reading assumes one. Far tiles of a tilted view
  can lack the grey and the note.
- The first end-to-end scenario lets the style and the tiles up to zoom 7 come from the live service.
