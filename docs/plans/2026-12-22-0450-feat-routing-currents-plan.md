---
title: Routing with currents (backlog item 3)
type: feat
status: active
date: 2026-12-22
---

# Routing with currents

## Context

Backlog item 3 asked for a currents layer, a tide curve and routing that uses currents. The first
two already exist: the « Courants » map layer (`src/layers/registry.ts`, Météo-France currents
model) and the Mer tab charts for current speed/direction plus the tide curve with high and low
waters (`src/panels/marine.ts`, `src/panels/sailing.ts`). What is missing is the routing: both the
optimised (isochrone) and the direct (time-step) calculation say « pas de courant ».

## Requirements

- R1. The optimised route accounts for the surface current: the boat's displacement over the
  ground is its displacement through the water plus the current's drift.
- R2. The direct-route comparison uses the same current, so the « gain » stays fair.
- R3. Currents are optional data: a failed or empty marine request never blocks the routing; the
  route is computed without current and the result says so.
- R4. A grid node with no current (land, outside the ocean model) counts as no current, not as a
  gap that stops the calculation; the hours after the end of the current forecast also count as
  no current, and the result says so.
- R5. The caution and the « Hypothèses » list say whether current was used, and up to what speed.
- R6. One extra marine request, same grid as the wind, its cost reserved against the free tier.

## Units

- U1. `src/tools/routing/current.ts` (new): `CurrentGridData`, `CurrentGrid.at(p, t)` (bilinear
  on the vector over the corners that have data, linear in time; null = no current),
  `currentGridRequest`, `fetchCurrentGrid` (marine API, `ocean_current_velocity`,
  `ocean_current_direction`, `wind_speed_unit=kn`, direction is where the current goes to),
  `driftDestination`, `groundAlongKn` (speed made good along a fixed heading with a cross current:
  the helmsman crabs into it). Tests: `tests/unit/routing-current.test.ts`.
- U2. `isochrone.ts`: optional `current` function; drift added at each sub-step and in the
  final approach; route points carry `sogKn`, `currentKn`, `currentTo`; the result carries the
  strongest current met.
- U3. `timestep.ts`: optional `current`; ground speed along the leg via `groundAlongKn`.
- U4. `runner.ts`: `RunRequest.current?: CurrentGridData`.
- U5. `route.ts` + `plan.ts`: fetch the current grid alongside the wind (failure tolerated),
  pass it to both calculations, adapt `routingCaution`, the notes and `assumptions`.

## Not done, on purpose

- The polar is still read on the true wind; the wind felt over a moving water mass is not
  corrected for the current (second-order for tidal streams under 3 kn).
- No tidal-stream atlas: the current is the ocean model's (Météo-France 0.08° where available),
  coarse in narrow passages and estuaries; the caution says it.
- Coasts are still not modelled.

## Verification

`npx tsc --noEmit`, `npx vitest run`, `npm run e2e` all green; unit tests prove that a following
current shortens the ETA, a head current lengthens it, a cross current deflects the isochrone
route, a missing node is no current, and a failed current fetch still routes.
