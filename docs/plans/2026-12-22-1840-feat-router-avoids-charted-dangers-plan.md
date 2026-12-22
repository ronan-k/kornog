---
title: "feat: The way round keeps off charted dangers"
type: feat
status: active
date: 2026-12-22
product_contract_source: ce-plan-bootstrap
depth: standard
---

# feat: The way round keeps off charted dangers

## Summary

The route tool already finds a way by water round the drawn coastline, and since 9eef316 it names
the rocks, wrecks and cardinal marks a route passes too close to. It does not yet act on them: the
way round can run straight over a charted rock and then report it. This plan makes the search for
the way round, and the mask handed to the optimised routing, keep off the ground those marks warn
about, and makes the departure planner say so when the route it recommends still has known dangers
on it.

---

## Problem Frame

A sailor who ticks « Contourner la côte automatiquement » reads the resulting track as the one to
follow. Today that track only knows the coastline of the basemap. Between Camaret and Audierne it
cuts across the rocks of the Toulinguet and the Raz; the panel then lists them under « Danger,
tronçon … », which is honest but leaves the sailor to move the points by hand. The marks are
already in the app (`public/seamarks`, read by `src/layers/marks/store.ts`), the ground each one
warns about is already computed (`keepOuts` in `src/tools/route-hazards.ts`), and a function that
writes that ground into the search (`coverDangers`) exists with unit tests but is called by
nothing.

The departure planner (« Meilleure heure de départ ») sails the same followed route and labels one
departure « Recommandé » / « Départ conseillé ». That word must not be read as « the track is
safe » when the hazard report of that track is not empty.

## Requirements

- R1. With « Contourner la côte » on, the way round keeps off the ground of every known danger in
  the area searched: 0.15 NM round a rock, wreck, obstruction or isolated danger mark, and the
  quarter of 0.3 NM behind a cardinal mark (the existing `keepOuts` rules, unchanged).
- R2. Where no way exists that keeps off all of them (a harbour entrance, a marked channel, an end
  of the route inside such ground), a way is still found; it passes as far from each danger as the
  water allows rather than straight over it, and the existing hazard report names what it passes.
- R3. A user's straight leg that is clear of land but crosses such ground is no longer « followed
  as it is »: it is replaced by a way round, like a leg that touches land.
- R4. The optimised routing (isochrones) uses the same mask, so its track keeps off the same
  ground.
- R5. The panel says what was done: the sentence about the diverted track names known dangers as a
  reason; the hint under the checkbox no longer says rocks and marks are ignored, and says the
  source is OpenStreetMap and incomplete. Nothing claims the track is safe.
- R6. When the marks of the area cannot all be read, the way round is still computed (on the
  coastline alone, or with the marks that were read), the answer is not kept for next time, and the
  existing sentence « Une partie des dangers et des balises n’a pas pu être lus » remains the
  warning. Outside the extracted waters nothing changes.
- R7. The departure planner's lead sentence and its recommended row say, when the hazard report of
  the route sailed is not empty (dangers, unread files or uncovered waters), that the track itself
  is to be checked, with the count of known dangers.
- R8. With « Contourner la côte » off, behaviour is unchanged: straight legs, hazards reported.

### Success Criteria

- On synthetic masks: a rock on the straight line between two points in open water yields a path
  whose every segment stays out of the rock's ground; two rocks leaving a gap narrower than both
  grounds yield a path through the gap, nearer its middle than either rock.
- Live check in a real browser, on the preview build: Camaret → Audierne and Brest → Douarnenez
  give a track with no « Danger, tronçon » sentence; Lorient → Port-Tudy (Groix) gives a track
  that is found, with at most the dangers of the harbour entrances named.
- No new long task: solving stays in the worker, and a route of 100 NM still answers in the same
  order of time as before (the zones are painted once per mask).

---

## Scope Boundaries

- Only the marks the app already holds (OpenStreetMap seamarks of the extracted waters). No depth,
  no lateral marks, no restricted areas, no traffic lanes.
- The size of the ground kept off is not a setting: the two constants of `route-hazards.ts` stay.
- The straight route with the checkbox off is not altered.
- `COAST_CAUTION` (the caution under every result) keeps saying rocks and marks are not taken into
  account: it covers every status, including those where nothing was read, and understating is the
  safe side.

### Non-goals (considered and not built)

- Forbidding the ground outright (as land): a harbour ringed by cardinals would have no way out,
  and OpenStreetMap places some marks on the fairway itself.
- Avoiding dangers in the departure sweep separately: it already sails the followed route, so R1
  covers it.

---

## Key Technical Decisions

- KTD1. **Soft, graded cost, not a wall.** The ground kept off is written into the table of
  distances to land (`landDistance`), as today's unwired `coverDangers` does, but graded: a cell
  takes a value that grows from 1 at the mark to just under the « wanted » margin at the edge of
  the ground, never above what the table already says. The search then treats it exactly like
  water close to the coast: not « passable » for straight shortcuts, dear to cross, dearer near
  the centre. This gives R1 and R2 with the code that already handles narrow passages.
  Rationale: a uniform value (the current `coverDangers`) makes every forced crossing cost the
  same wherever it passes, so the shortest crossing runs over the rock; it also lets the passage
  opened round a forced way (`dist >= dist[c]`) reopen the whole ground.
- KTD2. **Zones are built where the mask is.** The page reads the marks of the box the mask will
  cover and sends the few fields needed (`lat`, `lon`, `kind`) with the `solve` call; the worker
  turns them into zones (`keepOuts`, quadratic in the number of cardinals) and paints them after
  each `landDistance`. The zone code moves to a module of `src/tools/routing/` with no import of
  the mark store, so the worker bundle does not pull the page's store in; `route-hazards.ts`
  re-exports it, existing tests keep their imports.
- KTD3. **A coarse mask still sees a point danger.** On long routes a cell can be larger than the
  ground of a rock; the cell holding the mark is always painted.
- KTD4. **The answer says how many zones were applied** (`dangers` on `WaterAnswerOk`) and the
  page knows whether marks were unread; wording and caching (R5, R6) follow from those two facts.
- KTD5. **Planner wording only.** R7 reads the hazard report the route tool already holds for the
  followed points; no new calculation.

---

## Implementation Units

### U1. Graded keep-out ground in the search (pure)

**Goal:** `followWater` accepts zones and keeps off them (R1, R2, R3); the zone code is
worker-safe.

**Requirements:** R1, R2, R3, R8.

**Dependencies:** none.

**Files:**
- `src/tools/routing/keep-out.ts` (new: `KeepOut`, `keepOuts`, `covers`, graded `coverDangers`,
  moved from `src/tools/route-hazards.ts`)
- `src/tools/route-hazards.ts` (imports and re-exports them)
- `src/tools/routing/water-path.ts` (`FollowOptions.zones`, painted after `landDistance`)
- `tests/unit/route-hazards.test.ts` (graded values), `tests/unit/routing-land.test.ts` or a new
  `tests/unit/routing-keep-out.test.ts` — catches geometry and grading errors on synthetic masks;
  misses real coasts and real mark density.

**Approach:** `coverDangers(g, dist, zones, wanted)` writes `min(dist, grade)` with `grade` from 1
at the centre to `wanted - 1` at the edge (for a cardinal: by distance from the mark inside its
quarter), and always paints the mark's own cell for a point danger. `followWater` calls it right
after `landDistance` when `opts.zones` is not empty; nothing else changes, since `passable`,
`weight` and the passage opening all read `dist`.

**Test scenarios:**
1. Open water, rock on the straight line: path has added points, every segment clear of the
   ground (checked with `routeHazards` returning nothing for the path).
2. Two rocks 300 m apart on the line, land far away: a path exists, passes between them, and its
   closest approach to each is more than a third of the gap.
3. Start point inside the ground of a rock: a path is found (no `no-way`), leaves the ground by
   the shortest side.
4. Cardinal north with a route passing south of it within 0.3 NM: path is moved north of the
   mark; passing north of it originally: path unchanged (no added point).
5. No zones: result identical to today's (`toEqual` on an existing fixture).
6. Coarse mask (cell 600 m), rock in open water: the rock's cell is not passable.
7. Ground never raises a value: a cell at distance 2 from land inside a zone edge keeps 2.

### U2. Zones through the worker and the route tool

**Goal:** the marks reach the search; answers say what was applied (R4, R5, R6).

**Requirements:** R1, R4, R5, R6.

**Dependencies:** U1.

**Files:**
- `src/tools/routing/land-tiles.ts` (`WaterRouteOptions.zones`, passed to every `followWater`;
  export the box a mask plan covers)
- `src/tools/routing/water-router.ts` (`solve` call carries slim marks; `WaterAnswerOk.dangers`)
- `src/tools/route.ts` (`askCoast` reads the marks of the box through `markStore`, tolerates
  failures, does not cache an answer whose marks were unread; hint text under the checkbox)
- `src/tools/route-coast.ts` (`coastSentences`: diverted-track sentence names known dangers when
  `answer.dangers > 0`)
- `tests/unit/route-coast.test.ts`, `tests/unit/route-coast-tiles.test.ts`,
  `tests/unit/routing-land.test.ts` — catch wiring and wording; miss the real worker transport.
- `tests/e2e/route-coast.spec.ts` (one scenario with mocked tiles and a mocked seamark file: the
  track bends round a rock and no « Danger, tronçon » is shown) — catches the worker path in a real
  browser; misses live data.

**Approach:** the box is the one of `planMask(points, maxZoom, 1)`; marks outside it are simply not
applied when the search widens. Marks are filtered to the kinds `keepOuts` uses before being
posted. The isochrone search needs no change: it reads `passable` from the same answer.

**Test scenarios:**
1. `createWaterService` inline with a fake tile reader and one rock: answer `dangers === 1`, path
   bent; without marks `dangers === 0`.
2. `again` after new land keeps the zones (path still clear of the rock).
3. `coastSentences` with `dangers > 0` and added points mentions « dangers connus »; with
   `dangers === 0` the sentence is today's, byte for byte.
4. Mark store rejecting one file: `askCoast` still answers, answer not cached (second call asks
   the router again).
5. e2e as above, at desktop and phone viewport.

### U3. The planner names the dangers of the track it recommends

**Goal:** R7.

**Requirements:** R7.

**Dependencies:** none (reads the existing report).

**Files:**
- `src/tools/departure-view.ts` (`departureLead` and the view take an optional track note)
- `src/tools/route.ts` (`computeDepartures` passes the note built from `askHazards(points)`)
- `tests/unit/departure-view.test.ts`, `tests/e2e/departures.spec.ts`

**Approach:** note = « Tracé à vérifier : N danger(s) connu(s) sur le tracé (voir ci-dessus). » or
the unread/outside variant; appended to the lead when a departure is recommended, and shown under
the « Recommandé » badge row as text. Absent when the report is clean.

**Test scenarios:**
1. Lead with a recommended departure and a note ends with the note; without note unchanged.
2. No recommended departure: note not appended (the lead already says none is advised).
3. e2e: mocked seamark with a rock on the forced entrance, lead contains « Tracé à vérifier ».

---

## Verification

`npx tsc --noEmit`, `npx vitest run`, `npm run e2e`, then the live check of the three passages of
the success criteria on the preview build with screenshots of the track.

## Risks

- Dense marks (Lorient, Morbihan entrance, Brest narrows): the ground of neighbouring marks
  overlaps and closes the fairway; KTD1 keeps a way but the track may wander. Mitigation: live
  check of Lorient → Groix; if the track is worse than the straight leg there, cap the grade so
  that crossing a ground's edge is cheaper.
- OpenStreetMap marks misplaced or duplicated: a track bent for nothing. Accepted; the wording
  names the source.
- Worker message size: a few thousand slim marks at most, well under a megabyte.

## Assumptions

- The marks of the mask box at spread 1 are enough; widened searches are rare and only lose the
  avoidance, not the report.
- « Recommandé » in the backlog note means both the lead sentence and the badge row.

## Deferred / Open Questions

- Whether the size of the ground should follow the « Distance à la côte » setting.
- Lateral marks and depth contours as further keep-out sources.

## Review findings folded in (2026-12-22)

These replace the text above where they differ.

- KTD1 revised: the ground is kept in its own table (`keep`, 255 outside, graded 1 at the mark to
  `wanted - 1` at the edge), not merged into the distances to land. A cell is open water only when
  both tables say so. The passage opened round a forced way opens a cell only when it is no closer
  to land **and** no deeper in a ground than the way cell itself, so a way hugging a coast or
  leaving a harbour cannot reopen the ground of a rock beside it. Cells on a ground weigh 4 at the
  edge to 12 at the mark (land margin stays 3 to 6), so a forced crossing keeps away from the mark.
- A cell belongs to a ground as soon as its centre or one of its corners does, with a quarter of a
  cell added to the radius: a line through open cells then agrees with the hazard report, which
  keeps the exact distances. On a coarse mask the cell of a point danger and one cell behind a
  cardinal are always kept off.
- R4 reworded: inside a passage that had to be opened through a ground, the optimised routing may
  go anywhere the passage is open; the hazard report still names what it passes.
- KTD4 revised: the answer lists the user's legs that were clear of the coast but crossed a ground
  (`zoneLegs`); only then does the diverted-track sentence name dangers, as « dangers connus pris
  en compte », never « évités ». The page adds `marksUnread` to the answer; `coastSentences` then
  says the way was computed without all known dangers and « Vérifier à nouveau » is offered.
- `askCoast` numbers its requests: an older one whose marks arrive late never overtakes a newer
  one; reading marks has its own short deadline and the coast timeout starts after it.
- U1 scenario 2 corrected: the gap is the only way (land walls); in open water two rocks are simply
  gone round.
- U3: the track note is kept with the shown sweep so that changing the limits keeps it; it is also
  given when the coast status of the track is not « avoided ». Never « 0 danger ».
- With « Contourner la côte » off, the optimised routing still gets the mask with the grounds.
- Added scenarios: arrival on a ground, a via point on a ground, isochrone on a mask with grounds,
  grading at `wanted` of 4.
- Not done from the review: a timing test with dense marks (checked by hand in the live run).
