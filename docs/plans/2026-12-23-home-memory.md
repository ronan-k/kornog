---
title: Kornog remembers me and answers at once
date: 2026-12-23
type: feat
status: active
---

# Home port, last view, tools with words

**Why.** Every launch started from France at zoom 4.6 with a card to close. A sailor opens the app to know "can I go out, when, and where". The answer must be there before the first tap.

## Options looked at

| Question | Options | Choice |
|---|---|---|
| What opens at launch | (a) the full place panel of the home port; (b) a compact card; (c) a separate dashboard page | **b.** (a) hides half the map under seven tabs and puts a place in the link; (c) is one more screen to leave |
| Card on a phone | (a) sheet at the very bottom, like a place; (b) sheet standing on the bottom bar | **b.** Couches, Outils and the timeline stay in reach: the card was not asked for, so it takes nothing away |
| Card on a computer | right, where places open; left, under the search | **Left.** Nothing moves when it opens or goes, and a place opens beside it |
| Data for home and favourites | one request per spot; the place panel's own requests; one request with every spot | **One request with every spot** (one for wind and weather, one for the sea). The billed weight is the same, spots x 1 each; the wait is one round trip |
| Fit of a spot | a new score; the hour ratings of the Fenêtre tab | **The hour ratings**, over a half-day. The verdict is the sentence of the day cards |
| Tools on a computer | labels on 13 buttons; groups with menus; the jobs in words and the rest in « Plus » | **Jobs in words**: Favoris, Ma position, Itinéraire, Naviguer, Mouillage, Régate, then « Plus » |

## Rules

1. **Question.** « D'où naviguez-vous ? » is asked once per device, also to people who already used Kornog without a home port. Search, my position, or « Plus tard ». Any other action closes it for good. Réglages can ask it again.
2. **Home port** (`kornog.home.v1`): name, position, on the device only. A port taken from the GPS is rounded to 0.01 degree and named after the nearest known place. Set from the place panel or Réglages, each time with « Annuler ».
3. **Opening.** The address wins, always. It says nothing: last view (`kornog.view.v1`: layer, models, camera, overlays; never the hour, the place or the comparison), camera on the home port when there is one, home card open. The address is this device's own last view (a tab reopened by the phone): the card opens, the camera stays. Any other address: no card. The logo brings the card back.
4. **Home card.** The « Aujourd'hui » block without its ribbon, always for the present hour, then the next window inside the limits over 7 days when the next hours have none. The warning on what is not checked stays. It closes when a place or a tool opens, and comes back when a place opened from it closes.
5. **« Où naviguer ? »** Home and up to 19 favourites, for a morning (8 h to 13 h) or an afternoon (13 h to 18 h) in each spot's own time zone. Order: share of hours inside the limits; then too calm before too strong; unknown last. A missing wave height is said, and never counts as inside the limits.
6. **Honesty.** The card carries the time its data was received; a copy says it is one. A failed sea request says so and can be retried.
7. **Place panel.** Models, runs, default limits: one closed « Sources et limites » block. Warnings stay in sight. A place opened by coordinates within 2 km of a favourite, the home port or a tide port reads « Près de Brest ».

## Not done here

Observed wind, the route tool, layer loading (other branches). No push notification, no sync between devices: there is no server.
