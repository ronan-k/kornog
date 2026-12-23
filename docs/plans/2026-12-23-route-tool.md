# Route tool: departure, arrival, go

The tool answered well but asked too much first: a form of twelve controls, then a button. A sailor
now gives two places and reads the answer. Everything else keeps working, one level down.

## Phone

```
 editing (half sheet)                  result (half sheet, map in sight)
┌──────────────────────────────┐      ┌──────────────────────────────┐
│            map               │      │   map: both routes drawn,    │
│                              │      │   the chosen one bold        │
├────────── ▬▬▬ ───────────────┤      ├────────── ▬▬▬ ───────────────┤
│ Itinéraire                 ✕ │      │ La Trinité → Le Palais     ✎ │
│ ○ Départ   [Ma position   ]  │      │ J/109 · départ maintenant    │
│ ● Arrivée  [Le Palais     ] ⇅│      │ ┌───────────┐ ┌───────────┐  │
│ + Ajouter une étape          │      │ │Plus rapide│ │Plus court │  │
│   suggestions while typing   │      │ │ 3 h 40    │ │ 4 h 05    │  │
│ [J/109 · club]               │      │ │ arr 14:10 │ │ arr 14:35 │  │
│ Départ (Maintenant)(Choisir) │      │ └───────────┘ └───────────┘  │
│        (Meilleur départ)     │      │ [Démarrer] Enregistrer Partag│
│ Mes routes                   │      │ ✓ Dans vos limites           │
│ Réglages avancés ▸  Plus ▸   │      │ wind, gust, sea, beat, motor │
└──────────────────────────────┘      │ legs … notes ▸ advanced ▸    │
                                      └──────────────────────────────┘
```

Desktop: the same column on the left; the two fields never fold.

## Decisions

- **The fields are the route.** Slots (two or more, some empty) are the source of truth; the points on
  the map are the filled slots. A tap fills the field being edited, else the first empty one, else it
  adds a step at the end, as today.
- **Names first.** Search, favourite, home port, port or mark within 2 km (« Près de … »), else
  coordinates in small. Names go to the legs, the GPX, the link and the saved routes.
- **No « Calculer ».** With both ends known the direct route is computed, then the optimised one when
  the free quota takes it without waiting, the route is short enough and has no step (the optimiser
  joins two points only; with steps it is offered, and says that it ignores them).
- **Two results, one shown.** Each keeps its plan, export and judgement. Choosing a card, or its line on
  the map, swaps what is shown; nothing is computed again.
- **Best departure** is a third card and its table; it never replaces the plan. One, three or five days.
- **Limits judge, they do not compute.** Changing one re-judges the plans and the departures in place.
- **Kept.** The draft is in the address (`trajet=`) and on the device; saved routes are on the device.
  « Ma position » is written `ici` in the address, never as coordinates: whoever opens the link starts
  from their own position.
- **A port on land** starts at the nearest water, said as a fact and not as a warning.

## One level down

« Réglages avancés »: means of travel, polars or fixed speed, efficiency, polar and boat settings,
calculation step, way round the coast, distance off it. « Plus »: points and coordinates (insert,
reorder, map centre), GPX in and out, CSV, measure, MarineTraffic. « Météo détaillée et notes » under
the legs: chart, table, notes, assumptions.

## Not done here

Times stay in the time zone of the device. The optimiser does not go through steps.
