---
title: Marine API current speed honours wind_speed_unit ms, sea level gives indicative tides
date: 2026-12-19
category: integration-issues
module: marine panel
problem_type: integration_issue
component: api_layer
symptoms:
  - "Ocean current speed shown in the wrong unit"
root_cause: wrong_api
resolution_type: code_fix
severity: medium
tags: [open-meteo, marine, ocean-current, tide, units]
---

# Marine API current speed honours wind_speed_unit ms, sea level gives indicative tides

## Problem
`ocean_current_velocity` from the Open-Meteo marine API follows `wind_speed_unit`, with a km/h default. Treating it as m/s without asking gives wrong values.

## Solution
Send `wind_speed_unit=ms` so the response is m/s (verified today through `hourly_units`), then convert once at display. See the request parameters in `src/panels/marine.ts`.

`sea_level_height_msl` includes tide and surge. The marine panel derives indicative high and low water times from its extremes (`tideExtremes`) and labels them as indicative, not a substitute for the tide tables.

## Prevention
- Check `hourly_units` in a real response before trusting a unit.
- Keep the "indicatif" wording on any tide UI.
