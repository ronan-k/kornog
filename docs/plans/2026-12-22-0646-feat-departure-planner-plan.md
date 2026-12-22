---
title: "feat: Departure planner (best departure time over 5 days)"
type: feat
status: active
date: 2026-12-22
product_contract_source: ce-plan-bootstrap
depth: standard
---

# feat: Departure planner (best departure time over 5 days)

## Summary

Backlog item 5. In the route tool, for a boat with polars, a new action « Meilleure heure de
départ » sails the user's own route at every hourly departure over the next 5 days with the
existing polar time-step calculation, on one shared wind request, and shows a score table
(departure, arrival, duration, strongest wind and gusts, time spent beating, engine hours, score).
« Choisir » on a row sets the departure and runs the normal passage plan for it.

---

## Problem Frame

A sailor with a passage in mind (Brest → Belle-Île, Lorient → Groix) does not first ask « how long
will it take if I leave at 10:00 », but « when should I leave this week ». Today the route tool
answers the first question only: the user must change the departure by hand and recompute, one
request each time. The polar engine (`timeStepRoute`) is pure and fast, and the forecast for the
route's sample points can be fetched once for the whole window, so the whole week can be compared
in one go.

## Requirements

- R1. For the route on screen (at least two waypoints, boat mode, « Polaires » or « Routage
  optimisé » calculation), the user can ask for the best departure over the next 5 days.
- R2. Candidates are every whole hour from the next whole hour to 5 days later (120 candidates).
- R3. Each candidate is sailed along the user's waypoints with the user's polar, efficiency and
  pro settings (same engine as the « Polaires » calculation), on one forecast request shared by
  all candidates; its cost is reserved against the free-tier budget like every other request.
- R4. Each candidate shows: departure, arrival, duration, strongest mean wind and strongest gust
  met along the passage, share of the sailing time spent beating (no-go zone, tacking), engine
  hours, and a score out of 100.
- R5. A candidate whose passage runs past the forecast, or meets a missing wind value, or is
  becalmed, is listed as « non calculable » with the reason; it is never scored and never shown as
  calm (see `docs/solutions/best-practices/sailing-ui-never-show-unknown-wind-as-calm.md`).
- R6. The user sets a « vent maxi accepté » (knots, default 25). A candidate whose strongest wind
  exceeds it, or whose strongest gust exceeds it by more than 35 %, is flagged « au-delà de votre
  limite » and cannot be the recommended departure.
- R7. The result opens with one sentence naming the recommended departure (highest score among
  candidates within the limit), its arrival and duration; when none is within the limit or none is
  calculable it says so plainly.
- R8. « Choisir » on a candidate sets the departure field to that time and runs the current
  calculation (polar plan or optimised route) for it.
- R9. Stale (offline cached) forecasts carry the same « Prévision hors ligne du … » note as the
  other route results, and the routing caution is shown.
- R10. The calculation can be cancelled and shows progress; the page stays responsive.
- R11. Accessible: real table with caption and column headers, the recommended row marked in text
  (not only colour), status messages announced, buttons reachable by keyboard.

### Success Criteria

- On a mocked forecast where the wind is weak for the first day and fair afterwards, the
  recommended departure falls in the fair window and the table lists 120 candidates.
- No extra request is sent per candidate: one forecast request (per 100 sample points) for the
  whole sweep.

---

## Scope Boundaries

- The route is the one on screen (waypoints or GPX import). No named saved-routes store.
- The sweep uses the direct route along the waypoints (time-step), not the isochrone optimiser, even
  when « Routage optimisé » is selected: 120 isochrone runs on a wind grid would be slow and the
  grid request covers only 5 days from one departure. The result says so.
- No current in the sweep (the « Polaires » calculation does not use it either); the caution says
  « pas de courant ».

### Non-goals (considered and not built)

- Daylight / night-time share in the score: useful, but adds sunrise logic per candidate and a
  weighting choice nobody asked for. Would change if Ronan asks for « arriver de jour ».
- Wave height in the score: needs a marine request per sample point; the « Polaires » plan does
  not use waves either. Would change with a marine-aware routing item.
- Tunable score weights: one fixed, explained formula is easier to trust; the raw columns are all
  shown so the sailor can judge differently.
- Running the sweep in a Web Worker: 120 time-step runs on ≤ 100 sample series take well under a
  second for a 300 NM route; chunked work with yields between batches keeps the page responsive.
  Would change if profiling shows long tasks over 200 ms on a phone.

### Deferred to Follow-Up Work

- A chart of duration and wind against departure time (the table is enough for a first version).

---

## Key Technical Decisions

- KTD1. **Pure module `src/tools/routing/departures.ts`.** Candidate generation, per-candidate
  metrics and scoring are pure functions over `timeStepRoute`, unit-testable without the DOM. The
  async sweep (batches, yields, progress, cancellation) lives in the same module but takes a
  `yieldFn` so tests run it synchronously.
- KTD2. **One forecast fetch.** `fetchRouteHourly` (already used by the polar mode) over the window
  [first candidate, last candidate + passage horizon], horizon = the polar mode's rule
  (≥ 1 day, distance at 2 kn, ≤ 10 days), capped by the 16-day forecast. Sample points come from
  `planRoute` as in `computePolar`. Cost: 100 locations × 5 variables, billed as 14 days
  (`docs/solutions/best-practices/open-meteo-bills-under-14-days-as-14.md`) = same as one polar
  calculation.
- KTD3. **Gusts by distance and time.** The engine's wind function has no gusts; the sweep gets a
  `gustAt(distKm, tMs)` function built in `route.ts` from the same hourly blocks (nearest sample
  point by distance, nearest hour within one hour, null otherwise). Strongest gust is the max over
  the sample points at their passing time (`timeAtDistance`). Null gusts give « — », never 0.
- KTD4. **Score (out of 100), explained in the UI:** `65 × (fastest duration / duration) +
  35 × (1 − beating share)`, rounded; the fastest duration is taken over calculable candidates.
  Candidates beyond the limit (R6) keep their score but are flagged and excluded from the
  recommendation. Beating share = sum of the legs' tacking hours (`tackH`, a new field of `TimeStepLeg` filled from
  the engine's existing tacking-time accumulator) over total hours, so a single-leg passage that
  beats part of the time gets a share strictly between 0 and 1.
  Engine hours are shown but not scored (the motor setting is the user's choice).
- KTD5. **Limit stored separately.** `kornog.departures.v1` in localStorage holds `{ maxWindKn }`
  (10–60, default 25), read through the existing storage guard pattern used by `loadPolarPrefs`.
- KTD6. **Rendering in its own view module `src/tools/departure-view.ts`**, like `plan-view.ts`:
  takes the evaluated candidates and callbacks, returns a node. Table shows the 10 best by score
  first (recommended row first, labelled « Recommandé »), then a `<details>` « Tous les départs
  (120) » in time order. Keeps the result readable on a phone.

---

## Implementation Units

### U1. Departure sweep and scoring (pure)

**Goal:** candidates, per-candidate metrics, scores, recommendation, async sweep.

**Requirements:** R2, R3, R4, R5, R6, R7, R10.

**Dependencies:** none.

**Files:**
- `src/tools/routing/departures.ts` (new)
- `src/tools/routing/timestep.ts` (expose `tackH` per leg)
- `tests/unit/routing-departures.test.ts` (new) — catches metric and score errors on synthetic
  winds; misses real-forecast quirks and UI wiring.

**Approach:**
1. `departureCandidates(nowMs, days, stepMs)` → whole hours from the next whole hour.
2. `evaluateDeparture(input, departureMs, gustAt)` runs `timeStepRoute` and returns either
  `{ ok: true, departureMs, etaMs, durationH, maxWindKn, maxGustKn | null, beatingShare, motorH }`
  or `{ ok: false, departureMs, reason }` (reason from the engine's error message).
3. Strongest wind: leg `twsKn` is a time-weighted mean, so the wind function is evaluated at
  each recorded track point (distance, time) and the maximum kept.
4. `scoreDepartures(results, maxWindKn)` adds `score`, `overLimit`, and picks `recommended`.
5. `sweepDepartures(...)` evaluates in batches of ~10, awaits `yieldFn` between batches, reports
  progress, stops when `isCancelled()`.

**Patterns to follow:** `src/tools/routing/timestep.ts` (pure, French messages),
`tests/unit/routing-timestep.test.ts` (synthetic constant winds).

**Test scenarios:**
- 120 candidates starting at the next whole hour, one hour apart.
- Constant 12 kn beam wind: all candidates calculable, same duration, scores equal; beating share 0.
- Wind from dead ahead: beating share close to 1, score lower than a beam-reach candidate.
- One leg whose wind veers from ahead to abeam half-way: beating share strictly between 0 and 1.
- Wind series that is calm for the first 24 h then 12 kn: earlier candidates slower or « non
  calculable »; recommended falls after the calm.
- Wind function returning null after 48 h: a candidate whose passage crosses it is not calculable
  with the engine's reason and has no score.
- Wind 30 kn with limit 25: flagged over limit, not recommended; if all are over limit,
  `recommended` is null.
- Gust 34 kn with wind 20 and limit 25: over limit (34 > 25 × 1.35 = 33.75).
- `gustAt` returning null everywhere: `maxGustKn` null, candidate still scored.
- Cancellation after the first batch: the sweep stops and reports cancelled.

**Verification:** unit tests green, strict tsc clean.

### U2. Score table view

**Goal:** render the summary sentence, the score explanation, the top-10 table, the full list.

**Requirements:** R4, R5, R6, R7, R8, R11.

**Dependencies:** U1.

**Files:**
- `src/tools/departure-view.ts` (new)
- `src/styles/tools.css` (rows, recommended marker, score bar)
- `tests/unit/departure-view.test.ts` (new, jsdom) — catches table structure, labels and callback
  wiring; misses layout on a real phone.

**Approach:** `renderDepartures({ results, recommended, maxWindKn, onChoose, multiDay formatting })`
returns a section: lead sentence, one-line explanation of the score, table (caption, `th scope`),
non-calculable rows showing the reason across the metric cells, over-limit rows with a text badge,
« Choisir » buttons with an accessible name including the departure time.

**Patterns to follow:** `src/tools/plan-view.ts`, `h()` from `src/ui/dom.ts`, number formats in
`route.ts`.

**Test scenarios:**
- Recommended row first in the top table and labelled « Recommandé ».
- 120 results: top table has 10 rows, the details list has 120 rows in time order.
- A non-calculable row shows its reason and no « Choisir » button.
- An over-limit row shows « au-delà de votre limite ».
- No recommendation: lead sentence says no departure fits the limit.
- Clicking « Choisir » calls `onChoose` with that departure time.
- Null gust shows « — ».

**Verification:** unit tests green.

### U3. Wiring in the route tool, limit setting, e2e

**Goal:** the button, the fetch, the progress and cancel, « Choisir », the limit input.

**Requirements:** R1, R3, R8, R9, R10.

**Dependencies:** U1, U2.

**Files:**
- `src/tools/route.ts`
- `src/tools/routing/departures.ts` (limit load/save, if not done in U1)
- `tests/e2e/departures.spec.ts` (new) — catches the end-to-end flow on a mocked forecast in a
  real browser; misses live-API behaviour.

**Approach:**
1. A secondary button « Meilleure heure de départ (5 jours) » next to the compute button, shown
  when boat + polar mode and ≥ 2 waypoints; a number field « Vent maxi accepté (nœuds) » beside it.
2. On click: invalidate, fetch with `fetchRouteHourly` (KTD2), build `alongRouteWind` and `gustAt`,
  sweep with progress bar and « Annuler », render with `renderDepartures`, stale note, caution.
3. `onChoose(ms)`: set `departure`, update `depInput`, call `compute()`; announce it.
4. Budget refusal and fetch errors reuse `showFailure`.

**Patterns to follow:** `computePolar` and `computeIsochrone` in `src/tools/route.ts`;
`tests/e2e/mobile-sea.spec.ts` for mocking Open-Meteo.

**Test scenarios:**
- e2e: two waypoints near Brest, mocked forecast (calm first 24 h, 12 kn after), click the
  button: the table appears with a recommended row after the calm and 120 rows in the full list;
  « Choisir » fills the departure field with that time and shows the passage plan.
- e2e: the button is hidden in « Vitesse fixe » mode.

**Verification:** `npx tsc --noEmit`, `npx vitest run`, `npm run e2e` all green.

---

## Risks

- Main-thread time on long routes: mitigated by batches with yields; measured in the e2e run.
- The free-tier minute ceiling (500): one request of cost 100, same as the polar mode.

## Assumptions

- (Autonomous run, no user to confirm.) Hourly candidates, a 25 kn default limit, the 35 % gust
  margin and the 65/35 score weights are choices made here, explained in the UI, for Ronan to
  adjust.
- The isochrone optimiser is not swept (see Scope Boundaries).

## Sources & Research

- `src/tools/route.ts` (`computePolar`, `fetchRouteHourly`, `planRoute`, `rowsFromBlocks`)
- `src/tools/routing/timestep.ts`, `src/tools/routing/wind.ts`
- `docs/solutions/best-practices/open-meteo-bills-under-14-days-as-14.md`
- `docs/solutions/best-practices/sailing-ui-never-show-unknown-wind-as-calm.md`
