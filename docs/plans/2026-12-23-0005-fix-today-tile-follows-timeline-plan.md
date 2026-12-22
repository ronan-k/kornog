---
title: "fix: The tile of « Aujourd’hui » follows the hour of the timeline"
type: fix
status: active
date: 2026-12-23
depth: lightweight
---

# fix: The tile of « Aujourd’hui » follows the hour of the timeline

## Problem

A sailor moves the timeline to tomorrow 15 h, or picks that hour in the hourly table. The map, the
table and the charts move to it. The tile at the top of the forecast still reads « Maintenant, 22 h »
with the wind of the present hour: two hours on one screen, and nothing says which one a number
belongs to.

## Decision

The tile and the facts beside it (sea, rain, air) show the hour chosen. Everything below keeps
telling the day from the present: the sentence, the ribbon of the next 24 hours, the limits, the
tides, sunrise and sunset.

- While the timeline is on « now », or on its step nearest to the present hour, nothing changes:
  « Maintenant, 22 h ».
- Otherwise the tile names the day and the hour: « Aujourd’hui, 14 h », « Demain, 15 h »,
  « Mer. 24, 6 h ». The label is underlined with dots and has the title « Heure choisie sur la frise ».
- The chosen hour is framed on the ribbon when it is among the next 24 hours.
- An hour the forecast does not reach says « Pas de vent prévu pour l’heure choisie sur la frise. »
- The line of sources under the card names the model of the hour shown.

## Units

- U1. `src/panels/today.ts`: `pickedTime`, `dayWord`; the tile, `facts` and `seaNow` read the hour
  shown; the ribbon still starts from the present and takes the index to frame.
- U2. `src/panels/meteogram.ts`: the card is drawn again when the time of the map settles (the
  same debounce as the table and the charts).
- U3. `src/styles/forecast.css`: the two marks.
- U4. Tests: `tests/unit/forecast-views.test.ts` (nearest step stays « Maintenant », values of the
  hour chosen, day names, ribbon mark, hour out of reach); `tests/e2e/forecast-day.spec.ts` (an hour
  picked in the table changes the tile).

## Not done

- No button on the tile to come back to the present: the timeline is the control for the hour.
- While the timeline plays, the card is drawn again at each step that settles.
